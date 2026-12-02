import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import type { Clock } from "../../src/index.ts";
import { testWithFileModes } from "../platform.ts";
import {
  authDir,
  cli,
  deviceFile,
  EPOCH_MS,
  lockDeadlineClock,
  PROD,
  PROD_ENDPOINTS,
  scratch,
} from "./fixture.ts";
import { LOGIN, modeOf, setUp } from "./login-fixture.ts";
import { accessTokenOf, DEVICE_GRANT, deviceCodeOf, refreshTokenOf } from "./provider.ts";

const FIFOS_EXIST = process.platform !== "win32";
const LOCK_STAND_INS = FIFOS_EXIST ? ["symlink", "fifo"] : ["symlink"];

testWithFileModes(
  "a second login after the Operator approves returns signed-in and stores the Token Set at 0600 in a 0700 folder",
  async () => {
    const { home, provider, run } = await setUp();
    await run();
    provider.approve();
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(r.data).toEqual({ state: "signed-in", server: PROD });
    expect(r.next).toBeUndefined();
    expect(provider.polls().map((p) => p.body)).toEqual([
      { grant_type: DEVICE_GRANT, device_code: deviceCodeOf(1), client_id: "acme-cli" },
    ]);
    expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toEqual({
      accessToken: accessTokenOf(1),
      refreshToken: refreshTokenOf(1),
      expiresAt: EPOCH_MS + 5000 + 3_600_000,
      issuedAt: EPOCH_MS + 5000,
      id: expect.any(String),
      afterRejection: false,
      server: PROD,
      data: PROD_ENDPOINTS,
    });
    expect(await modeOf(join(authDir(home), "tokens.json"))).toBe(0o600);
    expect(await modeOf(authDir(home))).toBe(0o700);
    expect(await readdir(authDir(home))).toEqual(["tokens.json"]);
    expect((await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
      token: accessTokenOf(1),
    });
  },
);

testWithFileModes(
  "login sets an auth/ folder that already existed as 0755 to 0700, and a lock left by a dead pid does not block it",
  async () => {
    const { home, run } = await setUp();
    await mkdir(authDir(home), { recursive: true, mode: 0o755 });
    await chmod(authDir(home), 0o755);
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    await writeFile(
      join(authDir(home), "lock.json"),
      JSON.stringify({ pid, takenAt: EPOCH_MS, id: "dead-holder" }),
    );
    const r = await run();
    expect(r.data).toMatchObject({ state: "pending" });
    expect(await modeOf(authDir(home))).toBe(0o700);
    expect(await modeOf(join(authDir(home), "device.json"))).toBe(0o600);
    expect(await readdir(authDir(home))).toEqual(["device.json"]);
  },
);

test("a lock held by a live call fails login TOKEN_STORE_BUSY after LOCK_WAIT_MS, and the wait stops on cancel", async () => {
  const { home, time, provider, run } = await setUp({ time: lockDeadlineClock() });
  await mkdir(authDir(home), { recursive: true });
  await writeFile(
    join(authDir(home), "lock.json"),
    JSON.stringify({ pid: process.pid, takenAt: EPOCH_MS, id: "live-holder" }),
  );
  const started = time.clock.now();
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_STORE_BUSY"]);
  expect(time.clock.now() - started).toBeGreaterThanOrEqual(45_000);
  expect(provider.requests).toEqual([]);

  const cancel = new AbortController();
  let sleeps = 0;
  const clock: Clock = {
    now: time.clock.now,
    sleep: async (ms, signal) => {
      sleeps += 1;
      cancel.abort("SIGINT");
      await time.clock.sleep(ms, signal);
    },
  };
  const cancelled = await cli.run(LOGIN, {
    env: { XDG_CONFIG_HOME: home },
    fetch: provider.fetch,
    clock,
    signal: cancel.signal,
  });
  expect(cancelled.error?.code).toBe("TOKEN_STORE_BUSY");
  expect(sleeps).toBe(1);
});

test("login fails TOKEN_STORE_UNAVAILABLE naming the store folder and XDG_CONFIG_HOME when XDG_CONFIG_HOME is a regular file", async () => {
  const { home, provider, run } = await setUp();
  const notAFolder = join(home, "config");
  await writeFile(notAFolder, "");
  const r = await run({ env: { XDG_CONFIG_HOME: notAFolder } });
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNAVAILABLE"]);
  expect(r.error?.message).toContain(authDir(notAFolder));
  expect(r.error?.hint).toContain("XDG_CONFIG_HOME");
  expect(r.error?.hint).not.toContain("AGENTCLI_TOKEN_STORE");
  expect(provider.requests).toEqual([]);
});

test("a device.json whose verificationUri is not an https URL is a damaged store", async () => {
  const { home, run } = await setUp();
  await mkdir(authDir(home), { recursive: true });
  await writeFile(
    join(authDir(home), "device.json"),
    JSON.stringify(
      deviceFile({
        deviceCode: "secret-device-code-1",
        userCode: "USER-1",
        verificationUri: "http://id.example.com/activate",
        expiresAt: EPOCH_MS + 900_000,
        interval: 5,
      }),
    ),
  );
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
});

test("a symlink or a FIFO in place of the lock file is a damaged store, failing at once, and logout repairs it", async () => {
  for (const make of LOCK_STAND_INS) {
    const { home, run, time } = await setUp();
    await mkdir(authDir(home), { recursive: true });
    const lock = join(authDir(home), "lock.json");
    if (make === "symlink") {
      const target = join(await scratch(), "elsewhere");
      writeFileSync(target, JSON.stringify({ pid: process.pid, takenAt: EPOCH_MS, id: "x" }));
      await symlink(target, lock);
    } else {
      expect(spawnSync("mkfifo", [lock]).status).toBe(0);
    }
    const started = time.clock.now();
    const r = await run();
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
    expect(time.clock.now()).toBe(started);
    const out = await cli.run(["auth", "logout"], {
      env: { XDG_CONFIG_HOME: home },
      clock: time.clock,
    });
    expect(out.exitCode).toBe(0);
    expect((await run()).data).toMatchObject({ state: "pending" });
  }
});
