import { randomUUID } from "node:crypto";
import { type FileHandle, link, lstat, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;
const TRANSIENT_DEADLINE_MS = 5000;
const FIRST_BACKOFF_MS = 1;
const MAX_BACKOFF_MS = 50;
const CLAIM_ATTEMPTS = 5;
const TRANSIENT_ERRORS: ReadonlySet<string> =
  process.platform === "win32" ? new Set(["EPERM", "EACCES", "EBUSY"]) : new Set();

export const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

// ENOTDIR: a component above the folder is a file, so no folder can be there.
export const NOTHING_THERE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/** A file that stayed in use too long to read or change: Windows kept refusing it, or other calls kept replacing it. */
export class FileBusy extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FileBusy";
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
export const retryTransient = async <T>(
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
        throw new FileBusy(`${paths.join(" and ")} stayed held for ${TRANSIENT_DEADLINE_MS} ms.`, {
          cause: error,
        });
    }
    await delay(backoff);
  }
};

export const removeFile = (path: string): Promise<void> =>
  retryTransient([path], () => rm(path, { force: true }));

export const moveFile = (from: string, to: string): Promise<void> =>
  retryTransient([from, to], () => rename(from, to));

/** What a file is written from: text, bytes, or chunks as a stream yields them. */
export type FileContent = string | Uint8Array | AsyncIterable<Uint8Array>;

/** A new empty file in `dir` created at mode 0600, hidden beside `name` under a name no other write uses, open for writing; the caller closes and removes or moves it. */
export const openTemporary = async (
  dir: string,
  name: string,
): Promise<{ readonly path: string; readonly file: FileHandle }> => {
  for (;;) {
    const path = join(dir, `.${name}.${randomUUID()}.tmp`);
    try {
      const file = await retryTransient([path], () => open(path, "wx", FILE_MODE));
      return { path, file };
    } catch (error) {
      if (errnoOf(error) === "EEXIST") continue;
      throw error;
    }
  }
};

/** A new file in `dir` holding `content` at mode 0600, under a name no other write uses; removed again when the write fails or `signal` aborts it. */
const writeTemporary = async (
  dir: string,
  name: string,
  content: FileContent,
  signal?: AbortSignal,
): Promise<{ readonly path: string; readonly size: number }> => {
  const { path, file } = await openTemporary(dir, name);
  let size: number;
  try {
    await file.chmod(FILE_MODE);
    await file.writeFile(content, signal ? { signal } : {});
    ({ size } = await file.stat());
  } catch (error) {
    await file.close();
    await removeFile(path);
    throw error;
  }
  await file.close();
  return { path, size };
};

/** Makes `name` hold `content`, replacing what is there all at once; returns the bytes written. */
export const replaceWith = async (
  dir: string,
  name: string,
  content: FileContent,
  signal?: AbortSignal,
): Promise<number> => {
  const temporary = await writeTemporary(dir, name, content, signal);
  try {
    await moveFile(temporary.path, join(dir, name));
  } catch (error) {
    await removeFile(temporary.path);
    throw error;
  }
  return temporary.size;
};

/** A new empty file in `dir` at mode 0600, under a name `nameOf` gives that no file had, open for writing; the caller closes it. */
export const createNew = async (
  dir: string,
  nameOf: () => string,
): Promise<{ readonly name: string; readonly file: FileHandle }> => {
  const tried: string[] = [];
  while (tried.length < CLAIM_ATTEMPTS) {
    const name = nameOf();
    tried.push(name);
    try {
      const file = await retryTransient([join(dir, name)], () =>
        open(join(dir, name), "wx", FILE_MODE),
      );
      return { name, file };
    } catch (error) {
      if (errnoOf(error) === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error(
    `Expected a free name in ${dir} within ${CLAIM_ATTEMPTS} tries, but each was taken: ${tried.join(", ")}.`,
  );
};

/** Writes `content` under a new name `nameOf` gives, never replacing a file, and renames it into place once whole; returns the name and the bytes written. */
export const placeNew = async (
  dir: string,
  nameOf: () => string,
  content: FileContent,
  signal?: AbortSignal,
): Promise<{ readonly name: string; readonly size: number }> => {
  const { name, file } = await createNew(dir, nameOf);
  await file.close();
  try {
    return { name, size: await replaceWith(dir, name, content, signal) };
  } catch (error) {
    await removeFile(join(dir, name));
    throw error;
  }
};

/** Makes `name` hold `text` only if nothing is there, all at once, so it is never seen empty; false when something is. */
export const publish = async (dir: string, name: string, text: string): Promise<boolean> => {
  const { path: temporary } = await writeTemporary(dir, name, text);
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
