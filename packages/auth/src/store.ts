import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CliError, Clock } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { parseJson } from "./json.ts";

export const LOCK_STALE_MS = 60_000;
export const LOCK_POLL_MS = 50;
export const LOCK_WAIT_MS = 45_000;
export const GUARD_STALE_MS = 10_000;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const TOKENS_FILE = "tokens.json";
const DEVICE_FILE = "device.json";
const LOCK_FILE = "lock";
const GUARD_FILE = "lock.takeover";
// The range of a JavaScript Date (ECMA-262 §21.4.1.1), so a stored time always converts.
export const MAX_DATE_MS = 8_640_000_000_000_000;

export interface TokenSet {
  /** Unique to each set stored, so a call can tell whether the stored set is the one it sent a token from. */
  readonly id: string;
  readonly accessToken: string;
  readonly expiresAt?: number | undefined;
  /** When the provider issued it, so a lifetime shorter than the refresh margin can be told apart. */
  readonly issuedAt?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly afterRejection: boolean;
}

// isolatedDeclarations needs TokenSet spelled out; the annotation keeps the schema in step with it.
// RFC 6750 §2.1 b64token: what an `Authorization: Bearer` header can carry.
export const BEARER_TOKEN: RegExp = /^[A-Za-z0-9\-._~+/]+=*$/;

/** An absolute `https://` URL, the only scheme the device code, tokens and the Operator's sign-in page travel over. */
export const HttpsUrl: z.ZodType<string> = z
  .string()
  .refine((url) => URL.canParse(url) && new URL(url).protocol === "https:");

const EpochMs = z.number().int().min(-MAX_DATE_MS).max(MAX_DATE_MS);

const TokenSetSchema: z.ZodType<TokenSet> = z.object({
  id: z.string().min(1),
  accessToken: z.string().regex(BEARER_TOKEN),
  expiresAt: EpochMs.optional(),
  issuedAt: EpochMs.optional(),
  refreshToken: z.string().min(1).optional(),
  afterRejection: z.boolean(),
});

/** A device flow in progress (RFC 8628 §3.2): its codes, when it expires and how many seconds apart to poll. */
export interface DeviceFlow {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string | undefined;
  readonly expiresAt: number;
  readonly interval: number;
}

const DeviceFlowSchema: z.ZodType<DeviceFlow> = z.object({
  deviceCode: z.string().min(1),
  userCode: z.string().min(1),
  verificationUri: HttpsUrl,
  verificationUriComplete: HttpsUrl.optional(),
  expiresAt: z.number().int().min(-MAX_DATE_MS).max(MAX_DATE_MS),
  interval: z.number().positive(),
});

const HolderRecord = z.object({
  pid: z.number().int().positive(),
  takenAt: z.number(),
  id: z.string().min(1),
});
type HolderRecord = z.infer<typeof HolderRecord>;

/** Where a test may stop a lock call to order it against another. */
export type LockStep = "guard-judged" | "guarded" | "release-checked" | "acquired";

export interface LockContext {
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly busy: () => CliError;
  readonly unreadable: () => CliError;
  readonly pause?: ((step: LockStep) => Promise<void>) | undefined;
}

const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

/** What stands where the store folder belongs: nothing, a real directory, or something else. */
export type StoreFolder = "absent" | "folder" | "other";

export const storeFolder = async (dir: string): Promise<StoreFolder> => {
  try {
    return (await lstat(dir)).isDirectory() ? "folder" : "other";
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return "absent";
    throw error;
  }
};

/** Whether `dir` is there as a real directory; anything else in its place is unreadable. */
const isStoreDir = async (dir: string, unreadable: () => CliError): Promise<boolean> => {
  const folder = await storeFolder(dir);
  if (folder === "other") throw unreadable();
  return folder === "folder";
};

const ensureDir = async (dir: string, unreadable: () => CliError): Promise<void> => {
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
      file = await open(path, "wx", FILE_MODE);
    } catch (error) {
      if (errnoOf(error) === "EEXIST") continue;
      throw error;
    }
    try {
      await file.chmod(FILE_MODE);
      await file.writeFile(text);
    } catch (error) {
      await file.close();
      await rm(path, { force: true });
      throw error;
    }
    await file.close();
    return path;
  }
};

const replaceWith = async (dir: string, name: string, text: string): Promise<void> => {
  const temporary = await writeTemporary(dir, name, text);
  try {
    await rename(temporary, join(dir, name));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
};

/** Makes `name` hold `text` only if nothing is there, all at once, so it is never seen empty; false when something is. */
const publish = async (dir: string, name: string, text: string): Promise<boolean> => {
  const temporary = await writeTemporary(dir, name, text);
  try {
    await link(temporary, join(dir, name));
    return true;
  } catch (error) {
    if (errnoOf(error) === "EEXIST") return false;
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
};

const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (errnoOf(error) === "EPERM") return true;
    if (errnoOf(error) === "ESRCH") return false;
    throw error;
  }
};

// O_NOFOLLOW: a symlink is never read through; O_NONBLOCK: a FIFO in a file's place cannot block the open.
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** What a regular file at `path` holds, judged by its descriptor; a symlink or anything else that is not a regular file is "damaged". */
type Regular =
  | { readonly kind: "absent" }
  | { readonly kind: "damaged" }
  | {
      readonly kind: "file";
      readonly text: string;
      readonly ino: number;
      readonly modifiedAt: number;
    };

const readRegular = async (path: string): Promise<Regular> => {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(path, READ_FLAGS);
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

interface Held {
  readonly record: HolderRecord | null;
  readonly text: string;
  readonly ino: number;
  readonly modifiedAt: number;
}

/** The lock record at `path`, null when there is none, or "damaged" when something other than a regular file stands there. */
const look = async (path: string): Promise<Held | null | "damaged"> => {
  const read = await readRegular(path);
  if (read.kind !== "file") return read.kind === "absent" ? null : "damaged";
  const parsed = HolderRecord.safeParse(parseJson(read.text));
  return {
    record: parsed.success ? parsed.data : null,
    text: read.text,
    ino: read.ino,
    modifiedAt: read.modifiedAt,
  };
};

const sameFile = (a: Held, b: Held): boolean =>
  a.ino === b.ino && a.text === b.text && a.modifiedAt === b.modifiedAt;

/** What a store file holds: nothing, a valid value, or something damaged or unreadable. */
export type StoreFile<T> =
  | { readonly kind: "absent" }
  | { readonly kind: "found"; readonly value: T }
  | { readonly kind: "damaged" };

const ABSENT = { kind: "absent" } as const;
const DAMAGED = { kind: "damaged" } as const;

/** Removes what stands in place of the store folder when it is not a real directory, without following it. */
export async function removeStoreFolderEntry(dir: string): Promise<void> {
  if ((await storeFolder(dir)) === "other") await rm(dir, { force: true });
}

const inspectStoreFile = async <T>(
  dir: string,
  name: string,
  schema: z.ZodType<T>,
): Promise<StoreFile<T>> => {
  const folder = await storeFolder(dir);
  if (folder !== "folder") return folder === "absent" ? ABSENT : DAMAGED;
  let read: Regular;
  try {
    read = await readRegular(join(dir, name));
  } catch {
    // Any other failure to open or read it, such as EACCES, makes the file unusable as a store file.
    return DAMAGED;
  }
  if (read.kind !== "file") return read.kind === "absent" ? ABSENT : DAMAGED;
  const parsed = schema.safeParse(parseJson(read.text));
  return parsed.success ? { kind: "found", value: parsed.data } : DAMAGED;
};

const readStoreFile = async <T>(
  dir: string,
  name: string,
  schema: z.ZodType<T>,
  unreadable: () => CliError,
): Promise<T | null> => {
  const file = await inspectStoreFile(dir, name, schema);
  if (file.kind === "damaged") throw unreadable();
  return file.kind === "found" ? file.value : null;
};

/**
 * Removes the entry `name` in `dir`: a regular file or a symlink itself, never a link's target.
 * Anything else, such as a directory, is moved aside within `dir` to `.<name>-damaged-<uuid>`, keeping what it holds; that path is returned.
 */
const removeStoreEntry = async (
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
    await unlink(path);
    return null;
  }
  const aside = join(dir, `.${name}-damaged-${randomUUID()}`);
  try {
    await rename(path, aside);
  } catch (error) {
    throw Object.assign(unreadable(), { cause: error });
  }
  return aside;
};

/** Returns the path an entry that was not a regular file was moved aside to, if any. */
const removeStoreFile = async (
  dir: string,
  name: string,
  unreadable: () => CliError,
): Promise<string | null> =>
  (await isStoreDir(dir, unreadable)) ? removeStoreEntry(dir, name, unreadable) : null;

const isDamagedEntry = async (path: string): Promise<boolean> => {
  try {
    return !(await lstat(path)).isFile();
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return false;
    throw error;
  }
};

/** Whether something other than a regular file stands where the lock or its takeover guard belongs. */
export const lockDamaged = async (dir: string): Promise<boolean> =>
  (await isDamagedEntry(join(dir, LOCK_FILE))) || (await isDamagedEntry(join(dir, GUARD_FILE)));

/** Removes a lock or guard entry that is not a regular file, which no call ever holds, so the lock can be taken; returns the paths moved aside. */
export async function repairLock(dir: string, unreadable: () => CliError): Promise<string[]> {
  const moved: string[] = [];
  for (const name of [LOCK_FILE, GUARD_FILE]) {
    if (!(await isDamagedEntry(join(dir, name)))) continue;
    const aside = await removeStoreEntry(dir, name, unreadable);
    if (aside !== null) moved.push(aside);
  }
  return moved;
}

export const readTokenSet = (dir: string, unreadable: () => CliError): Promise<TokenSet | null> =>
  readStoreFile(dir, TOKENS_FILE, TokenSetSchema, unreadable);

export const inspectTokenSet = (dir: string): Promise<StoreFile<TokenSet>> =>
  inspectStoreFile(dir, TOKENS_FILE, TokenSetSchema);

/** Call it while holding the lock. */
export async function writeTokenSet(
  dir: string,
  set: TokenSet,
  unreadable: () => CliError,
): Promise<void> {
  await ensureDir(dir, unreadable);
  await replaceWith(dir, TOKENS_FILE, JSON.stringify(set));
}

/** Call it while holding the lock. */
export const clearTokenSet = (dir: string, unreadable: () => CliError): Promise<string | null> =>
  removeStoreFile(dir, TOKENS_FILE, unreadable);

export const readDeviceFlow = (
  dir: string,
  unreadable: () => CliError,
): Promise<DeviceFlow | null> => readStoreFile(dir, DEVICE_FILE, DeviceFlowSchema, unreadable);

export const inspectDeviceFlow = (dir: string): Promise<StoreFile<DeviceFlow>> =>
  inspectStoreFile(dir, DEVICE_FILE, DeviceFlowSchema);

/** Call it while holding the lock. */
export async function writeDeviceFlow(
  dir: string,
  flow: DeviceFlow,
  unreadable: () => CliError,
): Promise<void> {
  await ensureDir(dir, unreadable);
  await replaceWith(dir, DEVICE_FILE, JSON.stringify(flow));
}

/** Call it while holding the lock. */
export const clearDeviceFlow = (dir: string, unreadable: () => CliError): Promise<string | null> =>
  removeStoreFile(dir, DEVICE_FILE, unreadable);

const lockIn = (dir: string, { clock, signal, busy, unreadable, pause }: LockContext) => {
  const stop = async (step: LockStep): Promise<void> => {
    await pause?.(step);
  };
  const newRecord = (): HolderRecord => ({
    pid: process.pid,
    takenAt: clock.now(),
    id: randomUUID(),
  });

  // A leftover without a record has no time of ours in it, so it is judged by its file's time, on the clock that wrote it.
  const isStale = (held: Held, staleMs: number): boolean => {
    if (held.record === null) return Date.now() - held.modifiedAt > staleMs;
    return clock.now() - held.record.takenAt > staleMs || !pidExists(held.record.pid);
  };

  /** For taking the lock or guard: a record, or none; anything but a regular file there makes the store damaged. */
  const lookStrict = async (path: string): Promise<Held | null> => {
    const seen = await look(path);
    if (seen === "damaged") throw unreadable();
    return seen;
  };
  /** For releasing: a record, or none, since what is not a regular file is never this call's. */
  const lookHeld = async (path: string): Promise<Held | null> => {
    const seen = await look(path);
    return seen === "damaged" ? null : seen;
  };

  // Moved aside first, so only the guard judged stale is deleted; a fresh one moved by mistake is linked back unless another has taken its place.
  const removeStaleGuard = async (judged: Held): Promise<void> => {
    const aside = join(dir, `.${GUARD_FILE}.${randomUUID()}.stale`);
    try {
      await rename(join(dir, GUARD_FILE), aside);
    } catch (error) {
      if (errnoOf(error) === "ENOENT") return;
      throw error;
    }
    try {
      const moved = await lookHeld(aside);
      if (moved === null || sameFile(moved, judged)) return;
      await link(aside, join(dir, GUARD_FILE));
    } catch (error) {
      if (errnoOf(error) !== "EEXIST") throw error;
    } finally {
      await rm(aside, { force: true });
    }
  };

  /** One try at the guard: its id when this call holds it, else null. */
  const tryGuard = async (): Promise<string | null> => {
    const record = newRecord();
    if (await publish(dir, GUARD_FILE, JSON.stringify(record))) return record.id;
    const seen = await lookStrict(join(dir, GUARD_FILE));
    if (seen !== null && isStale(seen, GUARD_STALE_MS)) {
      await stop("guard-judged");
      await removeStaleGuard(seen);
    }
    return null;
  };

  const releaseGuard = async (id: string): Promise<void> => {
    const seen = await lookHeld(join(dir, GUARD_FILE));
    if (seen?.record?.id === id) await rm(join(dir, GUARD_FILE), { force: true });
  };

  const guarded = async (id: string, work: () => Promise<void>): Promise<void> => {
    try {
      await stop("guarded");
      await work();
    } finally {
      await releaseGuard(id);
    }
  };

  const takeOver = async (judged: Held): Promise<void> => {
    const id = await tryGuard();
    if (id === null) return;
    await guarded(id, async () => {
      const now = await lookStrict(join(dir, LOCK_FILE));
      if (now !== null && sameFile(now, judged)) await rm(join(dir, LOCK_FILE), { force: true });
    });
  };

  const publishLock = async (): Promise<string | null> => {
    const record = newRecord();
    return (await publish(dir, LOCK_FILE, JSON.stringify(record))) ? record.id : null;
  };

  /** One try at the lock: its id when this call holds it, else null. */
  const attempt = async (): Promise<string | null> => {
    const seen = await lookStrict(join(dir, LOCK_FILE));
    if (seen === null) return publishLock();
    if (!isStale(seen, LOCK_STALE_MS)) return null;
    await takeOver(seen);
    return publishLock();
  };

  // Release runs under the guard, so a takeover never removes a lock between its holder's check and its unlink, and goes on after a cancel.
  const release = async (id: string): Promise<void> => {
    const deadline = clock.now() + LOCK_WAIT_MS;
    for (;;) {
      const guard = await tryGuard();
      if (guard !== null) {
        await guarded(guard, async () => {
          const seen = await lookHeld(join(dir, LOCK_FILE));
          if (seen?.record?.id !== id) return;
          await stop("release-checked");
          await rm(join(dir, LOCK_FILE), { force: true });
        });
        return;
      }
      if (clock.now() >= deadline) return;
      await clock.sleep(LOCK_POLL_MS, new AbortController().signal);
    }
  };

  const ended = (deadline: number): boolean => signal.aborted || clock.now() >= deadline;

  const take = async (): Promise<string> => {
    await ensureDir(dir, unreadable);
    const deadline = clock.now() + LOCK_WAIT_MS;
    for (;;) {
      if (ended(deadline)) throw busy();
      const id = await attempt();
      if (id !== null) {
        await stop("acquired");
        if (!ended(deadline)) return id;
        await release(id);
        throw busy();
      }
      if (clock.now() >= deadline) throw busy();
      await clock.sleep(LOCK_POLL_MS, signal);
    }
  };

  return { take, release };
};

export async function withLock<T>(
  dir: string,
  ctx: LockContext,
  work: () => Promise<T>,
): Promise<T> {
  const lock = lockIn(dir, ctx);
  const id = await lock.take();
  try {
    return await work();
  } finally {
    await lock.release(id);
  }
}
