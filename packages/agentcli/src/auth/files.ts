import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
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

/** A store file Windows kept refusing past the retry deadline, as when another program holds it open. */
export class StoreFileHeld extends Error {
  constructor(paths: readonly string[], options: ErrorOptions) {
    super(`${paths.join(" and ")} stayed held for ${TRANSIENT_DEADLINE_MS} ms.`, options);
    this.name = "StoreFileHeld";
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
      if (performance.now() >= deadline) throw new StoreFileHeld(paths, { cause: error });
    }
    await delay(backoff);
  }
};

/** Removes the store file at `path`, if any. */
export const removeFile = (path: string): Promise<void> =>
  retryTransient([path], () => rm(path, { force: true }));

/** Moves the store file at `from` to `to`, replacing what is there. */
export const moveFile = (from: string, to: string): Promise<void> =>
  retryTransient([from, to], () => rename(from, to));

/** What stands where the store folder belongs: nothing, a real directory, or something else. */
export type StoreFolder = "absent" | "folder" | "other";

export const storeFolder = async (dir: string): Promise<StoreFolder> => {
  try {
    return (await lstat(dir)).isDirectory() ? "folder" : "other";
  } catch (error) {
    if (NOTHING_THERE.has(errnoOf(error) ?? "")) return "absent";
    throw error;
  }
};

/** Whether `dir` is there as a real directory; anything else in its place is unreadable. */
export const isStoreDir = async (dir: string, unreadable: () => CliError): Promise<boolean> => {
  const folder = await storeFolder(dir);
  if (folder === "other") throw unreadable();
  return folder === "folder";
};

export const ensureDir = async (dir: string, unreadable: () => CliError): Promise<void> => {
  if (!(await isStoreDir(dir, unreadable))) {
    await mkdir(dir, { recursive: true, mode: DIR_MODE });
    await isStoreDir(dir, unreadable);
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

// O_NOFOLLOW: a symlink is never read through; O_NONBLOCK: a FIFO in a file's place cannot block the open.
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** What a regular file at `path` holds, judged by its descriptor; a symlink or anything else that is not a regular file is "damaged". */
export type Regular =
  | { readonly kind: "absent" }
  | { readonly kind: "damaged" }
  | {
      readonly kind: "file";
      readonly text: string;
      readonly ino: number;
      readonly modifiedAt: number;
    };

export const readRegular = async (path: string): Promise<Regular> => {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await retryTransient([path], () => open(path, READ_FLAGS));
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return { kind: "absent" };
    if (errnoOf(error) === "ELOOP") return { kind: "damaged" };
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile()) return { kind: "damaged" };
    return {
      kind: "file",
      text: await file.readFile("utf8"),
      ino: info.ino,
      modifiedAt: info.mtimeMs,
    };
  } finally {
    await file.close();
  }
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
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path);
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
    await retryTransient([path, aside], () => rename(path, aside));
  } catch (error) {
    throw Object.assign(unreadable(), { cause: error });
  }
  return aside;
};

export const isDamagedEntry = async (path: string): Promise<boolean> => {
  try {
    return !(await lstat(path)).isFile();
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return false;
    throw error;
  }
};
