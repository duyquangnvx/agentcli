import { randomUUID } from "node:crypto";
import { link } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { Clock } from "../index.ts";
import { moveFile, publish, removeFile } from "../internal/atomic-file.ts";
import { errnoOf } from "../internal/guards.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import {
  ensureDir,
  isDamagedEntry,
  isEntryAbsent,
  readRegular,
  removeEntry,
} from "./store-files.ts";
import { StoreFault } from "./store-problem.ts";

export const LOCK_STALE_MS = 60_000;
export const LOCK_POLL_MS = 50;
export const LOCK_WAIT_MS = 45_000;
const GUARD_STALE_MS = 10_000;

const LOCK_FILE = "lock.json";
const GUARD_FILE = "lock.takeover";

const HolderRecord = z.object({
  pid: z.number().int().positive(),
  takenAt: z.number(),
  id: z.string().min(1),
});
type HolderRecord = z.infer<typeof HolderRecord>;

/** Where a test may stop a lock call to order it against another. */
export type LockStep = "guard-judged" | "guarded" | "release-checked" | "acquired";

/** The call a lock waits within: a wait that ends, by `signal` or after `LOCK_WAIT_MS`, fails as a busy `StoreFault`. */
export interface LockContext {
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly pause?: ((step: LockStep) => Promise<void>) | undefined;
  readonly root?: string | undefined;
}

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

interface Held {
  readonly record: HolderRecord | null;
  readonly text: string;
  readonly ino: bigint;
  readonly modifiedAt: number;
}

/** The lock record at `path`, null when there is none, or "damaged" when something other than a regular file stands there. */
const look = async (path: string): Promise<Held | null | "damaged"> => {
  const read = await readRegular(path);
  if (read.kind !== "file") return read.kind === "absent" ? null : "damaged";
  const parsed = HolderRecord.safeParse(jsonOrUndefined(read.text));
  return {
    record: parsed.success ? parsed.data : null,
    text: read.text,
    ino: read.ino,
    modifiedAt: read.modifiedAt,
  };
};

const sameFile = (a: Held, b: Held): boolean =>
  a.ino === b.ino && a.text === b.text && a.modifiedAt === b.modifiedAt;

export const isLockAbsent = (dir: string): Promise<boolean> => isEntryAbsent(join(dir, LOCK_FILE));

/** Whether something other than a regular file stands where the lock or its takeover guard belongs. */
export const lockDamaged = async (dir: string): Promise<boolean> =>
  (await isDamagedEntry(join(dir, LOCK_FILE))) || (await isDamagedEntry(join(dir, GUARD_FILE)));

/** Removes a lock or guard entry that is not a regular file, which no call ever holds, so the lock can be taken; returns the paths moved aside. */
export async function repairLock(dir: string): Promise<string[]> {
  const moved: string[] = [];
  for (const name of [LOCK_FILE, GUARD_FILE]) {
    if (!(await isDamagedEntry(join(dir, name)))) continue;
    const aside = await removeEntry(dir, name);
    if (aside !== null) moved.push(aside);
  }
  return moved;
}

const busy = (): StoreFault => new StoreFault({ kind: "busy" });

const lockIn = (dir: string, { clock, signal, pause, root }: LockContext) => {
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
    if (seen === "damaged") throw new StoreFault({ kind: "unreadable" });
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
      await moveFile(join(dir, GUARD_FILE), aside);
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
      await removeFile(aside);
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
    if (seen?.record?.id === id) await removeFile(join(dir, GUARD_FILE));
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
      if (now !== null && sameFile(now, judged)) await removeFile(join(dir, LOCK_FILE));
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
          await removeFile(join(dir, LOCK_FILE));
        });
        return;
      }
      if (clock.now() >= deadline) return;
      await clock.sleep(LOCK_POLL_MS, new AbortController().signal);
    }
  };

  const ended = (deadline: number): boolean => signal.aborted || clock.now() >= deadline;

  const take = async (): Promise<string> => {
    await ensureDir(dir, root);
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
