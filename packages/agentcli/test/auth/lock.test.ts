import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "vitest";

import type { RecordedEndpoints } from "../../src/auth/device-grant.ts";
import type { TokenSet } from "../../src/auth/grant.ts";
import {
  LOCK_POLL_MS,
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  type LockContext,
  type LockStep,
  withLock,
} from "../../src/auth/lock.ts";
import { openStore } from "../../src/auth/store.ts";
import { CliError, type Clock } from "../../src/index.ts";
import { testWithFileModes } from "../platform.ts";
import {
  authDir,
  cli,
  EPOCH_MS,
  fakeClock,
  lockDeadlineClock,
  PROD_ENDPOINTS,
  prodStoreAt,
  scratch,
} from "./fixture.ts";

// Stale locks, the takeover guard and file modes cannot be staged reliably through oauth(), so these lines test the lock and the store at their own seams.

const MODE_BITS = 0o777;
const MS_PER_S = 1000;
const TAKERS = 16;
const HELD_PAST_DEADLINE_TEST_MS = 15_000;
const busy = () => new CliError("TOKEN_STORE_BUSY", "The lock stayed held.");
const unreadable = () => new CliError("TOKEN_STORE_UNREADABLE", "The store cannot be read.");
const never = new AbortController().signal;

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & MODE_BITS;

/** A pid no process has: one that has just exited. */
const deadPid = (): number => {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  if (pid === undefined) throw new Error("Could not start a process to take its pid.");
  return pid;
};

const lockPath = (dir: string): string => join(dir, "lock.json");
const guardPath = (dir: string): string => join(dir, "lock.takeover");

/** A lock or guard record as another process would have left it. */
const writeRecord = async (
  path: string,
  holder: { pid: number; takenAt: number },
): Promise<void> => {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify({ ...holder, id: randomUUID() }));
};

const idIn = async (path: string): Promise<unknown> =>
  (JSON.parse(await readFile(path, "utf8")) as { id?: unknown }).id;

/** A promise to await and the function that settles it, to stop a call at one step until the test lets it go on. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

/** A clock the test moves by hand, whose sleeps wait a real millisecond without moving it, so waiters keep polling while a step is held. */
const steppedClock = () => {
  let now = EPOCH_MS;
  let sleepers: (() => void)[] = [];
  const clock: Clock = {
    now: () => now,
    sleep: () => {
      const woken = sleepers;
      sleepers = [];
      for (const wake of woken) wake();
      return delay(1);
    },
  };
  /** Settles at the next sleep, once a waiter has ended a try. */
  const nextSleep = (): Promise<void> =>
    new Promise((resolve) => {
      sleepers.push(resolve);
    });
  return { clock, pass: (ms: number) => (now += ms), nextSleep };
};

const storeIn = (dir: string) =>
  openStore(
    prodStoreAt(dir),
    { unreadable, busy },
    { clock: fakeClock().clock, signal: never, log: () => undefined },
  );

const writeTokens = async (dir: string, set: TokenSet<RecordedEndpoints>): Promise<void> => {
  await storeIn(dir).locked((writer) => writer.writeTokens(set));
};

const lockCtx = (clock: Clock, extra: Partial<LockContext> = {}): LockContext => ({
  clock,
  signal: never,
  busy,
  unreadable,
  ...extra,
});

/** Stops at `step` once, signalling `reached`, until `resume` is opened. */
const stopAt = (step: LockStep, reached: () => void, resume: Promise<void>) => {
  let stopped = false;
  return async (at: LockStep) => {
    if (at !== step || stopped) return;
    stopped = true;
    reached();
    await resume;
  };
};

testWithFileModes(
  "auth/ is made 0700, also when it already existed as 0755, and tokens.json is 0600",
  async () => {
    const fresh = await scratch();
    await writeTokens(authDir(fresh), {
      accessToken: "a-1",
      id: "set-1",
      afterRejection: false,
      data: PROD_ENDPOINTS,
    });
    expect(await modeOf(authDir(fresh))).toBe(0o700);
    expect(await modeOf(join(authDir(fresh), "tokens.json"))).toBe(0o600);

    const loose = await scratch();
    await mkdir(authDir(loose), { recursive: true });
    await chmod(authDir(loose), 0o755);
    await writeTokens(authDir(loose), {
      accessToken: "a-1",
      id: "set-1",
      afterRejection: false,
      data: PROD_ENDPOINTS,
    });
    expect(await modeOf(authDir(loose))).toBe(0o700);
    expect((await cli.run(["token"], { env: { XDG_CONFIG_HOME: loose } })).data).toEqual({
      token: "a-1",
    });
  },
);

testWithFileModes(
  "tokens.json is 0600 even under a umask that takes the owner's write bit",
  async () => {
    const home = await scratch();
    await mkdir(authDir(home), { recursive: true });
    const before = process.umask(0o277);
    try {
      await writeTokens(authDir(home), {
        accessToken: "a-1",
        id: "set-1",
        afterRejection: false,
        data: PROD_ENDPOINTS,
      });
    } finally {
      process.umask(before);
    }
    expect(await modeOf(join(authDir(home), "tokens.json"))).toBe(0o600);
  },
);

testWithFileModes(
  "taking the lock makes auth/ 0700, also when it already existed as 0755",
  async () => {
    const home = await scratch();
    await mkdir(authDir(home), { recursive: true });
    await chmod(authDir(home), 0o755);
    await withLock(authDir(home), lockCtx(fakeClock().clock), async () => {});
    expect(await modeOf(authDir(home))).toBe(0o700);
  },
);

const symlinkedAuthDir = async (): Promise<{ home: string; target: string }> => {
  const home = await scratch();
  const target = join(home, "elsewhere");
  await mkdir(target, { mode: 0o755 });
  await chmod(target, 0o755);
  await mkdir(join(authDir(home), ".."), { recursive: true });
  await symlink(target, authDir(home));
  return { home, target };
};

const codeOf = (failing: Promise<unknown>): Promise<unknown> =>
  failing.then(
    () => "resolved",
    (error: unknown) => (error instanceof CliError ? error.code : error),
  );

const writeThenLock = async (home: string): Promise<unknown[]> => [
  await codeOf(
    writeTokens(authDir(home), {
      accessToken: "a-1",
      id: "set-1",
      afterRejection: false,
      data: PROD_ENDPOINTS,
    }),
  ),
  await codeOf(withLock(authDir(home), lockCtx(fakeClock().clock), async () => {})),
];

test("an auth/ that is a symlink fails writes and the lock as unreadable, writing nothing in its target", async () => {
  const { home, target } = await symlinkedAuthDir();
  expect(await writeThenLock(home)).toEqual(["TOKEN_STORE_UNREADABLE", "TOKEN_STORE_UNREADABLE"]);
  expect(await readdir(target)).toEqual([]);
});

testWithFileModes("an auth/ that is a symlink leaves its target's mode as it was", async () => {
  const { home, target } = await symlinkedAuthDir();
  await writeThenLock(home);
  expect(await modeOf(target)).toBe(0o755);
});

test("concurrent writes each use a temporary name of their own: one whole file is left, and no temporary file", async () => {
  const home = await scratch();
  const sets = Array.from({ length: 20 }, (_, i) => ({
    accessToken: `access-${i}-${"x".repeat(4096)}`,
    id: "set-1",
    afterRejection: false,
    data: PROD_ENDPOINTS,
  }));
  await storeIn(authDir(home)).locked(async (writer) => {
    await Promise.all(sets.map((set) => writer.writeTokens(set)));
  });
  expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
  const r = await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } });
  expect(sets.map((set) => set.accessToken)).toContain(
    (r.data as { token: string } | undefined)?.token,
  );
});

test.runIf(process.platform === "win32")(
  "a write to a tokens.json another program holds open past the retry deadline fails busy, leaving no temporary file",
  async () => {
    const home = await scratch();
    const set = {
      accessToken: "a-1",
      id: "set-1",
      afterRejection: false,
      data: PROD_ENDPOINTS,
    };
    await writeTokens(authDir(home), set);
    const held = await open(join(authDir(home), "tokens.json"), "r");
    try {
      await expect(writeTokens(authDir(home), set)).rejects.toMatchObject({
        code: "TOKEN_STORE_BUSY",
      });
    } finally {
      await held.close();
    }
    expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
  },
  HELD_PAST_DEADLINE_TEST_MS,
);

test("a write whose rename fails leaves no temporary file behind", async () => {
  const home = await scratch();
  await mkdir(join(authDir(home), "tokens.json"), { recursive: true });
  await expect(
    writeTokens(authDir(home), {
      accessToken: "a-1",
      id: "set-1",
      afterRejection: false,
      data: PROD_ENDPOINTS,
    }),
  ).rejects.toThrow();
  expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
});

test("a lock file left by a pid that does not exist does not block the next call", async () => {
  const home = await scratch();
  const { clock, sleeps } = fakeClock();
  await writeRecord(lockPath(authDir(home)), { pid: deadPid(), takenAt: clock.now() });
  const ran = await withLock(authDir(home), lockCtx(clock), async () => "ran");
  expect(ran).toBe("ran");
  expect(sleeps).toEqual([]);
  expect(await readdir(authDir(home))).toEqual([]);
});

test("a lock older than LOCK_STALE_MS is taken over even when its pid exists", async () => {
  const home = await scratch();
  const { clock, sleeps } = fakeClock();
  await writeRecord(lockPath(authDir(home)), {
    pid: process.pid,
    takenAt: clock.now() - LOCK_STALE_MS - 1,
  });
  const ran = await withLock(authDir(home), lockCtx(clock), async () => "ran");
  expect(ran).toBe("ran");
  expect(sleeps).toEqual([]);
});

test("an empty lock file, as a process killed right after creating it leaves, is judged by its age on the real clock", async () => {
  const home = await scratch();
  const dir = authDir(home);
  await mkdir(dir, { recursive: true });
  await writeFile(lockPath(dir), "");
  const fresh = withLock(dir, lockCtx(lockDeadlineClock().clock), async () => "ran");
  await expect(fresh).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });

  const old = (Date.now() - LOCK_STALE_MS - MS_PER_S) / MS_PER_S;
  await utimes(lockPath(dir), old, old);
  expect(await withLock(dir, lockCtx(fakeClock(EPOCH_MS).clock), async () => "ran")).toBe("ran");
});

test("a temporary file left by a process killed before it published its lock does not block the next call", async () => {
  const home = await scratch();
  const dir = authDir(home);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `.lock.${randomUUID()}.tmp`), "");
  expect(await withLock(dir, lockCtx(fakeClock().clock), async () => "ran")).toBe("ran");
  expect(existsSync(lockPath(dir))).toBe(false);
});

test("the lock file is never empty: it appears with its whole record", async () => {
  const home = await scratch();
  const dir = authDir(home);
  const seen = await withLock(dir, lockCtx(fakeClock().clock), async () =>
    readFile(lockPath(dir), "utf8"),
  );
  expect(JSON.parse(seen)).toMatchObject({ pid: process.pid, takenAt: EPOCH_MS });
});

test("calls taking over one stale lock at once never both hold it", async () => {
  const home = await scratch();
  const clock: Clock = { now: () => Date.now(), sleep: () => delay(1) };
  await writeRecord(lockPath(authDir(home)), { pid: deadPid(), takenAt: clock.now() });
  let holding = 0;
  let most = 0;
  const calls = Array.from({ length: TAKERS }, (_, i) =>
    withLock(authDir(home), lockCtx(clock), async () => {
      holding += 1;
      most = Math.max(most, holding);
      await delay(2);
      holding -= 1;
      return i;
    }),
  );
  expect((await Promise.all(calls)).length).toBe(TAKERS);
  expect(most).toBe(1);
});

test("a holder releasing its lock never deletes the lock of a call that took it over meanwhile", async () => {
  const home = await scratch();
  const dir = authDir(home);
  const { clock, pass } = steppedClock();
  const atRelease = gate();
  const resumeRelease = gate();
  const first = withLock(
    dir,
    lockCtx(clock, { pause: stopAt("release-checked", atRelease.open, resumeRelease.opened) }),
    async () => {
      pass(LOCK_STALE_MS + 1);
    },
  );
  await atRelease.opened;

  const inSecond = gate();
  const leaveSecond = gate();
  const secondWaits = gate();
  const secondClock: Clock = {
    now: clock.now,
    sleep: (ms, signal) => {
      secondWaits.open();
      return clock.sleep(ms, signal);
    },
  };
  const second = withLock(dir, lockCtx(secondClock), async () => {
    inSecond.open();
    await leaveSecond.opened;
  });
  await Promise.race([inSecond.opened, secondWaits.opened]);
  resumeRelease.open();
  await first;
  await inSecond.opened;

  expect(existsSync(lockPath(dir))).toBe(true);
  const third = withLock(dir, lockCtx(lockDeadlineClock(clock.now()).clock), async () => "third");
  await expect(third).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  leaveSecond.open();
  await second;
});

test("removing a stale takeover guard never removes the fresh guard another call has made meanwhile", async () => {
  const home = await scratch();
  const dir = authDir(home);
  const { clock, nextSleep } = steppedClock();
  const dead = deadPid();
  await writeRecord(lockPath(dir), { pid: dead, takenAt: clock.now() });
  await writeRecord(guardPath(dir), { pid: dead, takenAt: clock.now() });

  const firstJudged = gate();
  const resumeFirst = gate();
  const first = withLock(
    dir,
    lockCtx(clock, { pause: stopAt("guard-judged", firstJudged.open, resumeFirst.opened) }),
    async () => "first",
  );
  await firstJudged.opened;

  const secondGuarded = gate();
  const resumeSecond = gate();
  const second = withLock(
    dir,
    lockCtx(clock, { pause: stopAt("guarded", secondGuarded.open, resumeSecond.opened) }),
    async () => "second",
  );
  await secondGuarded.opened;
  const secondGuard = await idIn(guardPath(dir));

  // The first call sleeps only once its try, the stale guard's removal included, has ended.
  const firstTried = nextSleep();
  resumeFirst.open();
  await firstTried;
  expect(existsSync(guardPath(dir))).toBe(true);
  expect(await idIn(guardPath(dir))).toBe(secondGuard);

  resumeSecond.open();
  expect(await Promise.all([first, second])).toEqual(["first", "second"]);
});

test("a held lock fails as busy after LOCK_WAIT_MS, polling every LOCK_POLL_MS, and the work never runs", async () => {
  const home = await scratch();
  const { clock, sleeps } = fakeClock();
  await writeRecord(lockPath(authDir(home)), { pid: process.pid, takenAt: clock.now() });
  let ran = false;
  const taken = withLock(authDir(home), lockCtx(clock), async () => {
    ran = true;
  });
  await expect(taken).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  expect(ran).toBe(false);
  expect(new Set(sleeps)).toEqual(new Set([LOCK_POLL_MS]));
  expect(sleeps.length * LOCK_POLL_MS).toBe(LOCK_WAIT_MS);
});

test("waiting for a held lock stops on cancel, through the signal its sleep is given, failing as busy", async () => {
  const home = await scratch();
  const cancel = new AbortController();
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => EPOCH_MS,
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        sleeps.push(ms);
        if (sleeps.length < 3) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
        setImmediate(() => cancel.abort("SIGINT"));
      }),
  };
  await writeRecord(lockPath(authDir(home)), { pid: process.pid, takenAt: EPOCH_MS });
  const taken = withLock(authDir(home), lockCtx(clock, { signal: cancel.signal }), async () => {});
  await expect(taken).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  expect(sleeps).toHaveLength(3);
});

test("a call cancelled, or past its wait, as it takes the lock releases it and fails as busy without running the work", async () => {
  for (const end of ["cancel", "deadline"] as const) {
    const home = await scratch();
    const dir = authDir(home);
    const { clock, pass } = steppedClock();
    const cancel = new AbortController();
    let ran = false;
    const taken = withLock(
      dir,
      lockCtx(clock, {
        signal: cancel.signal,
        pause: async (step) => {
          if (step !== "acquired") return;
          if (end === "cancel") cancel.abort("SIGTERM");
          else pass(LOCK_WAIT_MS);
        },
      }),
      async () => {
        ran = true;
      },
    );
    await expect(taken).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
    expect(ran).toBe(false);
    expect(existsSync(lockPath(dir))).toBe(false);
  }
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("the store writes and clears a token set or device flow only inside locked", async () => {
  const store = storeIn(authDir(await scratch()));
  // @ts-expect-error writing exists only on what locked hands its work
  store.writeTokens;
  // @ts-expect-error clearing exists only on what locked hands its work
  store.clearTokens;
  // @ts-expect-error writing exists only on what locked hands its work
  store.writeDevice;
  // @ts-expect-error clearing exists only on what locked hands its work
  store.clearDevice;
  const set = { accessToken: "a-1", id: "set-1", afterRejection: false, data: PROD_ENDPOINTS };
  await store.locked((writer) => writer.writeTokens(set));
  expect(await store.tokens()).toEqual(set);
  await store.locked((writer) => writer.clearTokens());
  expect(await store.tokens()).toBeNull();
});

test("a writer kept past its locked work refuses to write or clear", async () => {
  const store = storeIn(authDir(await scratch()));
  const kept = await store.locked(async (writer) => writer);
  const set = { accessToken: "a-1", id: "set-1", afterRejection: false, data: PROD_ENDPOINTS };
  await expect(kept.writeTokens(set)).rejects.toThrow(/lock/);
  await expect(kept.clearDevice()).rejects.toThrow(/lock/);
  expect(await store.tokens()).toBeNull();
});

test("inspect reads a store whose folder's parent is a file as absent, without throwing", async () => {
  const home = await scratch();
  await writeFile(join(home, "config"), "");
  const store = storeIn(join(home, "config", "auth", "https_id.example.com"));
  expect(await store.inspect()).toEqual({
    folder: "absent",
    tokens: { kind: "absent" },
    device: { kind: "absent" },
    loopback: { kind: "absent" },
    lockDamaged: false,
  });
});
