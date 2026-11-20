import { spawnSync } from "node:child_process";
import { chmod, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CliError, type Clock } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import {
  LOCK_POLL_MS,
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  withLock,
  writeTokenSet,
} from "../src/store.ts";
import { authDir, cli, EPOCH_MS, fakeClock, scratch } from "./fixture.ts";

// Nothing public writes the store or takes its lock until login and refresh land, so these lines test the store at its own interface.

const MODE_BITS = 0o777;
const busy = () => new CliError("TOKEN_STORE_BUSY", "The lock stayed held.");
const never = new AbortController().signal;

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & MODE_BITS;

/** A pid no process has: one that has just exited. */
const deadPid = (): number => {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  if (pid === undefined) throw new Error("Could not start a process to take its pid.");
  return pid;
};

const writeLock = async (dir: string, holder: { pid: number; takenAt: number }): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "lock"), JSON.stringify(holder));
};

/** The real time, with sleeps cut to a millisecond, so many concurrent waiters interleave without running out the wait. */
const quickClock: Clock = { now: () => Date.now(), sleep: () => delay(1) };

test("auth/ is made 0700, also when it already existed as 0755, and tokens.json is 0600", async () => {
  const fresh = await scratch();
  await writeTokenSet(authDir(fresh), { accessToken: "a-1", afterRejection: false });
  expect(await modeOf(authDir(fresh))).toBe(0o700);
  expect(await modeOf(join(authDir(fresh), "tokens.json"))).toBe(0o600);

  const loose = await scratch();
  await mkdir(authDir(loose), { recursive: true });
  await chmod(authDir(loose), 0o755);
  await writeTokenSet(authDir(loose), { accessToken: "a-1", afterRejection: false });
  expect(await modeOf(authDir(loose))).toBe(0o700);
  expect((await cli.run(["api"], { env: { XDG_CONFIG_HOME: loose } })).data).toEqual({
    token: "a-1",
  });
});

test("taking the lock makes auth/ 0700, also when it already existed as 0755", async () => {
  const home = await scratch();
  await mkdir(authDir(home), { recursive: true });
  await chmod(authDir(home), 0o755);
  await withLock(authDir(home), { clock: fakeClock().clock, signal: never, busy }, async () => {});
  expect(await modeOf(authDir(home))).toBe(0o700);
});

test("concurrent writes each use a temporary name of their own: one whole file is left, and no temporary file", async () => {
  const home = await scratch();
  const sets = Array.from({ length: 20 }, (_, i) => ({
    accessToken: `access-${i}-${"x".repeat(4096)}`,
    afterRejection: false,
  }));
  await Promise.all(sets.map((set) => writeTokenSet(authDir(home), set)));
  expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
  const r = await cli.run(["api"], { env: { XDG_CONFIG_HOME: home } });
  expect(sets.map((set) => set.accessToken)).toContain(
    (r.data as { token: string } | undefined)?.token,
  );
});

test("a lock file left by a pid that does not exist does not block the next call", async () => {
  const home = await scratch();
  const { clock, sleeps } = fakeClock();
  await writeLock(authDir(home), { pid: deadPid(), takenAt: clock.now() });
  const ran = await withLock(authDir(home), { clock, signal: never, busy }, async () => "ran");
  expect(ran).toBe("ran");
  expect(sleeps).toEqual([]);
  expect(await readdir(authDir(home))).toEqual([]);
});

test("a lock older than LOCK_STALE_MS is taken over even when its pid exists", async () => {
  const home = await scratch();
  const { clock, sleeps } = fakeClock();
  await writeLock(authDir(home), { pid: process.pid, takenAt: clock.now() - LOCK_STALE_MS - 1 });
  const ran = await withLock(authDir(home), { clock, signal: never, busy }, async () => "ran");
  expect(ran).toBe("ran");
  expect(sleeps).toEqual([]);
});

const TAKEOVER_ROUNDS = 5;
const TAKERS = 16;
const TAKEOVER_TIMEOUT_MS = 30_000;

test(
  "calls taking over one stale lock at once never both hold it",
  async () => {
    const dead = deadPid();
    for (let round = 0; round < TAKEOVER_ROUNDS; round += 1) {
      const home = await scratch();
      const clock = quickClock;
      await writeLock(authDir(home), { pid: dead, takenAt: clock.now() });
      let holding = 0;
      let most = 0;
      const calls = Array.from({ length: TAKERS }, (_, i) =>
        withLock(authDir(home), { clock, signal: never, busy }, async () => {
          holding += 1;
          most = Math.max(most, holding);
          await delay(2);
          holding -= 1;
          return i;
        }),
      );
      expect((await Promise.all(calls)).length).toBe(TAKERS);
      expect(most).toBe(1);
    }
  },
  TAKEOVER_TIMEOUT_MS,
);

test("a held lock fails as busy after LOCK_WAIT_MS, polling every LOCK_POLL_MS, and the work never runs", async () => {
  const home = await scratch();
  const { clock, sleeps } = fakeClock();
  await writeLock(authDir(home), { pid: process.pid, takenAt: clock.now() });
  let ran = false;
  const taken = withLock(authDir(home), { clock, signal: never, busy }, async () => {
    ran = true;
  });
  await expect(taken).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  expect(ran).toBe(false);
  expect(new Set(sleeps)).toEqual(new Set([LOCK_POLL_MS]));
  expect(sleeps.length * LOCK_POLL_MS).toBe(LOCK_WAIT_MS);
});

test("waiting for a held lock stops on cancel, failing as busy", async () => {
  const home = await scratch();
  const cancel = new AbortController();
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => EPOCH_MS,
    sleep: async (ms) => {
      sleeps.push(ms);
      if (sleeps.length === 3) cancel.abort("SIGINT");
    },
  };
  await writeLock(authDir(home), { pid: process.pid, takenAt: EPOCH_MS });
  const taken = withLock(authDir(home), { clock, signal: cancel.signal, busy }, async () => {});
  await expect(taken).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  expect(sleeps).toHaveLength(3);
});
