import { randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { chmod, lstat, mkdir, open, unlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import type { CliError } from "../index.ts";
import {
  DIR_MODE,
  FileBusy,
  moveFile,
  NOTHING_THERE,
  retryTransient,
} from "../internal/atomic-file.ts";
import { errnoOf } from "../internal/guards.ts";

const lstatEntry = (path: string): Promise<BigIntStats> =>
  retryTransient([path], () => lstat(path, { bigint: true }));

/** What stands where the store folder belongs: nothing, a real directory, or something else. */
export type StoreFolder = "absent" | "folder" | "other";

const folderAt = async (path: string): Promise<StoreFolder> => {
  try {
    return (await lstat(path)).isDirectory() ? "folder" : "other";
  } catch (error) {
    if (NOTHING_THERE.has(errnoOf(error) ?? "")) return "absent";
    throw error;
  }
};

const foldersDown = (root: string, dir: string): string[] => {
  const below = relative(root, dir)
    .split(sep)
    .filter((name) => name !== "");
  return [root, ...below.map((_name, index) => join(root, ...below.slice(0, index + 1)))];
};

/** The first of `root`, the `auth` folder, and the folders below it down to the store folder `dir` that is not a real directory, with what stands there. */
export const strayFolder = async (
  dir: string,
  root: string = dirname(dir),
): Promise<{ readonly path: string; readonly kind: "absent" | "other" } | null> => {
  for (const path of foldersDown(root, dir)) {
    const kind = await folderAt(path);
    if (kind !== "folder") return { path, kind };
  }
  return null;
};

/** What stands at the store folder `dir`: a link or file in place of it or of a folder holding it below `root` is `other`, so nothing is read or written through it. */
export const storeFolder = async (dir: string, root?: string): Promise<StoreFolder> =>
  (await strayFolder(dir, root))?.kind ?? "folder";

/** Whether `dir` is there as a real directory; anything else in its place is unreadable. */
export const isStoreDir = async (
  dir: string,
  unreadable: () => CliError,
  root?: string,
): Promise<boolean> => {
  const folder = await storeFolder(dir, root);
  if (folder === "other") throw unreadable();
  return folder === "folder";
};

export interface DirFailures {
  readonly unreadable: () => CliError;
  readonly unavailable?: ((errno: string, cause: unknown) => CliError) | undefined;
}

const makeDir = async (dir: string, unavailable: DirFailures["unavailable"]): Promise<void> => {
  try {
    await mkdir(dir, { recursive: true, mode: DIR_MODE });
  } catch (error) {
    const code = errnoOf(error);
    if (unavailable === undefined || code === undefined) throw error;
    throw unavailable(code, error);
  }
};

export const ensureDir = async (
  dir: string,
  { unreadable, unavailable }: DirFailures,
  root?: string,
): Promise<void> => {
  if (!(await isStoreDir(dir, unreadable, root))) {
    await makeDir(dir, unavailable);
    await isStoreDir(dir, unreadable, root);
  }
  await chmod(dir, DIR_MODE);
};

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const READ_TRIES = 5;
const NS_PER_MS = 1_000_000;

/** What a regular file at `path` holds; a symlink or anything else that is not a regular file is "damaged". */
export type Regular =
  | { readonly kind: "absent" }
  | { readonly kind: "damaged" }
  | {
      readonly kind: "file";
      readonly text: string;
      readonly ino: bigint;
      readonly modifiedAt: number;
    };

const ABSENT = { kind: "absent" } as const;
const DAMAGED = { kind: "damaged" } as const;

const entryAt = async (path: string): Promise<BigIntStats | null> => {
  try {
    return await lstatEntry(path);
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return null;
    throw error;
  }
};

const isSameEntry = (a: BigIntStats, b: BigIntStats): boolean => a.ino === b.ino && a.dev === b.dev;

const readOnce = async (path: string): Promise<Regular | "replaced"> => {
  const entry = await entryAt(path);
  if (entry === null) return ABSENT;
  if (!entry.isFile()) return DAMAGED;
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await retryTransient([path], () => open(path, READ_FLAGS));
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return "replaced";
    if (errnoOf(error) === "ELOOP") return DAMAGED;
    throw error;
  }
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || !isSameEntry(entry, opened)) return "replaced";
    return {
      kind: "file",
      text: await file.readFile("utf8"),
      ino: opened.ino,
      modifiedAt: Number(opened.mtimeNs) / NS_PER_MS,
    };
  } finally {
    await file.close();
  }
};

/** Reads `path` only when the file opened is the regular file `lstat` saw there, so a symlink is never read through on any platform; see CERT POS35-C. */
export const readRegular = async (path: string): Promise<Regular> => {
  for (let tries = 0; tries < READ_TRIES; tries += 1) {
    const read = await readOnce(path);
    if (read !== "replaced") return read;
  }
  throw new FileBusy(`${path} was replaced each of the ${READ_TRIES} times it was read.`);
};

/**
 * Removes the entry `name` in `dir`: a regular file or a symlink itself, never a link's target.
 * Anything else, such as a directory, is moved aside within `dir` to `.<name>-damaged-<uuid>`, keeping what it holds; that path is returned.
 */
export const removeEntry = async (
  dir: string,
  name: string,
  unreadable: () => CliError,
): Promise<string | null> => {
  const path = join(dir, name);
  let info: BigIntStats;
  try {
    info = await lstatEntry(path);
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return null;
    throw error;
  }
  if (info.isFile() || info.isSymbolicLink()) {
    await retryTransient([path], () => unlink(path));
    return null;
  }
  const aside = join(dir, `.${name}-damaged-${randomUUID()}`);
  try {
    await moveFile(path, aside);
  } catch (error) {
    throw Object.assign(unreadable(), { cause: error });
  }
  return aside;
};

export const isEntryAbsent = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    return errnoOf(error) === "ENOENT";
  }
};

export const isDamagedEntry = async (path: string): Promise<boolean> => {
  try {
    return !(await lstatEntry(path)).isFile();
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return false;
    throw error;
  }
};
