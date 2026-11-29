import { randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, rename, rm, unlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { CliError } from "../index.ts";

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const TRANSIENT_DEADLINE_MS = 5000;
const FIRST_BACKOFF_MS = 1;
const MAX_BACKOFF_MS = 50;
const TRANSIENT_ERRORS: ReadonlySet<string> =
  process.platform === "win32" ? new Set(["EPERM", "EACCES", "EBUSY"]) : new Set();

export const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

// ENOTDIR: a component above the folder is a file, so no folder can be there.
const NOTHING_THERE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/** A store file that stayed in use too long to read or change: Windows kept refusing it, or other calls kept replacing it. */
export class StoreFileBusy extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StoreFileBusy";
  }
}

const isOtherThanFile = async (path: string): Promise<boolean> => {
  try {
    return !(await lstat(path)).isFile();
  } catch (error) {
    const code = errnoOf(error) ?? "";
    if (NOTHING_THERE.has(code) || TRANSIENT_ERRORS.has(code)) return false;
    throw error;
  }
};

// Windows refuses to replace a file another call holds open, and keeps a removed file's name for a moment, both as EPERM; so each store operation is tried again there until a deadline, see ADR 0021.
const retryTransient = async <T>(
  paths: readonly string[],
  operation: () => Promise<T>,
): Promise<T> => {
  const deadline = performance.now() + TRANSIENT_DEADLINE_MS;
  for (let backoff = FIRST_BACKOFF_MS; ; backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)) {
    try {
      return await operation();
    } catch (error) {
      if (!TRANSIENT_ERRORS.has(errnoOf(error) ?? "")) throw error;
      const others = await Promise.all(paths.map(isOtherThanFile));
      if (others.includes(true)) throw error;
      if (performance.now() >= deadline)
        throw new StoreFileBusy(
          `${paths.join(" and ")} stayed held for ${TRANSIENT_DEADLINE_MS} ms.`,
          {
            cause: error,
          },
        );
    }
    await delay(backoff);
  }
};

export const removeFile = (path: string): Promise<void> =>
  retryTransient([path], () => rm(path, { force: true }));

export const moveFile = (from: string, to: string): Promise<void> =>
  retryTransient([from, to], () => rename(from, to));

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

/** The failures `ensureDir` raises: something in the folder's place, or a folder that cannot be made on this machine, for `errno`; without `unavailable`, the `mkdir` error itself. */
export interface DirFailures {
  readonly unreadable: () => CliError;
  readonly unavailable?: ((errno: string, cause: unknown) => CliError) | undefined;
}

const makeDir = async (dir: string, unavailable: DirFailures["unavailable"]): Promise<void> => {
  try {
    await mkdir(dir, { recursive: true, mode: DIR_MODE });
  } catch (error) {
    const code = errnoOf(error);
    if (unavailable === undefined || code === undefined || TRANSIENT_ERRORS.has(code)) throw error;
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

/** A new file in `dir` holding `text` at mode 0600, under a name no other write uses. */
const writeTemporary = async (dir: string, name: string, text: string): Promise<string> => {
  for (;;) {
    const path = join(dir, `.${name}.${randomUUID()}.tmp`);
    let file: Awaited<ReturnType<typeof open>>;
    try {
      file = await retryTransient([path], () => open(path, "wx", FILE_MODE));
    } catch (error) {
      if (errnoOf(error) === "EEXIST") continue;
      throw error;
    }
    try {
      await file.chmod(FILE_MODE);
      await file.writeFile(text);
    } catch (error) {
      await file.close();
      await removeFile(path);
      throw error;
    }
    await file.close();
    return path;
  }
};

export const replaceWith = async (dir: string, name: string, text: string): Promise<void> => {
  const temporary = await writeTemporary(dir, name, text);
  try {
    await moveFile(temporary, join(dir, name));
  } catch (error) {
    await removeFile(temporary);
    throw error;
  }
};

/** Makes `name` hold `text` only if nothing is there, all at once, so it is never seen empty; false when something is. */
export const publish = async (dir: string, name: string, text: string): Promise<boolean> => {
  const temporary = await writeTemporary(dir, name, text);
  try {
    await link(temporary, join(dir, name));
    return true;
  } catch (error) {
    if (errnoOf(error) === "EEXIST") return false;
    throw error;
  } finally {
    await removeFile(temporary);
  }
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
  throw new StoreFileBusy(`${path} was replaced each of the ${READ_TRIES} times it was read.`);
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
