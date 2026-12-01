import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  authDir,
  cli,
  fakeClock,
  noServer,
  PROD,
  scratch,
  storeTokens,
  TOKEN_ENV,
} from "./fixture.ts";
import { setUp } from "./login-fixture.ts";

const ACCESS = "secret-access-token";
const REFRESH = "secret-refresh-token";
const EXPIRES_AT = Date.UTC(2027, 0, 15, 8, 0, 0);

test("status reads signedIn: false when signed out, and also with only a pending flow", async () => {
  const home = await scratch();
  const env = { XDG_CONFIG_HOME: home };
  expect((await cli.run(["auth", "status"], { env })).data).toEqual({
    signedIn: false,
    server: PROD,
  });

  await mkdir(authDir(home), { recursive: true });
  await writeFile(join(authDir(home), "device.json"), JSON.stringify({ userCode: "WDJB-MJHT" }));
  expect((await cli.run(["auth", "status"], { env })).data).toEqual({
    signedIn: false,
    server: PROD,
  });
});

test("status and logout read a config folder under a file as signed out", async () => {
  const home = await scratch();
  await writeFile(join(home, "file"), "");
  const env = { XDG_CONFIG_HOME: join(home, "file", "config") };
  const status = await cli.run(["auth", "status"], { env });
  const logout = await cli.run(["auth", "logout"], { env, fetch: noServer().fetch });
  expect(logout.data).toEqual({ cleared: false, revoked: false });
  expect(status.data).toEqual({ signedIn: false, server: PROD });
});

test("status reads source: store with expiresAt for a stored Token Set with a refresh token, also once it is past expiresAt", async () => {
  const home = await scratch();
  await storeTokens(home, {
    accessToken: ACCESS,
    refreshToken: REFRESH,
    expiresAt: EXPIRES_AT,
    id: "set-1",
    afterRejection: false,
  });
  const before = fakeClock(EXPIRES_AT - 1000).clock;
  const after = fakeClock(EXPIRES_AT + 3_600_000).clock;
  for (const clock of [before, after]) {
    const r = await cli.run(["auth", "status"], { env: { XDG_CONFIG_HOME: home }, clock });
    expect(r.data).toEqual({
      signedIn: true,
      server: PROD,
      source: "store",
      expiresAt: "2027-01-15T08:00:00.000Z",
    });
  }
});

test("status reads signedIn: false with expiredAt from expiresAt on for a Token Set without a refresh token, and leaves it stored", async () => {
  const home = await scratch();
  const path = await storeTokens(home, {
    accessToken: ACCESS,
    expiresAt: EXPIRES_AT,
    id: "set-1",
    afterRejection: false,
  });
  const run = (now: number) =>
    cli.run(["auth", "status"], {
      env: { XDG_CONFIG_HOME: home },
      clock: fakeClock(now).clock,
    });
  expect((await run(EXPIRES_AT - 1)).data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    expiresAt: "2027-01-15T08:00:00.000Z",
  });
  for (const now of [EXPIRES_AT, EXPIRES_AT + 3_600_000]) {
    expect((await run(now)).data).toEqual({
      signedIn: false,
      server: PROD,
      expiredAt: "2027-01-15T08:00:00.000Z",
    });
  }
  expect(existsSync(path)).toBe(true);
});

test("status reads source: store without expiresAt for a Token Set that has none", async () => {
  const home = await scratch();
  await storeTokens(home, { accessToken: ACCESS, id: "set-1", afterRejection: false });
  const r = await cli.run(["auth", "status"], { env: { XDG_CONFIG_HOME: home } });
  expect(r.data).toEqual({ signedIn: true, server: PROD, source: "store" });
});

test("status reads source: env with tokenEnv set, whatever the store holds", async () => {
  for (const stored of [
    null,
    { accessToken: ACCESS, id: "set-1", afterRejection: false },
    { accessToken: ACCESS, id: "set-1", afterRejection: false, scope: "read write" },
    "{ damaged",
  ]) {
    const home = await scratch();
    if (stored !== null) await storeTokens(home, stored);
    const r = await cli.run(["auth", "status"], {
      env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "pat-1" },
    });
    expect(r.data).toEqual({ signedIn: true, server: PROD, source: "env" });
  }
});

test("status sends no request, and nothing it prints holds a token", async () => {
  const home = await scratch();
  await storeTokens(home, {
    accessToken: ACCESS,
    refreshToken: REFRESH,
    expiresAt: EXPIRES_AT,
    id: "set-1",
    afterRejection: false,
  });
  const { fetch, requests } = noServer();
  const { clock } = fakeClock(EXPIRES_AT + 1000);
  for (const isTTY of [false, true]) {
    for (const env of [
      { XDG_CONFIG_HOME: home },
      { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "pat-1" },
    ]) {
      const r = await cli.run(["auth", "status"], { env, fetch, clock, isTTY });
      expect(r.exitCode).toBe(0);
      for (const secret of [ACCESS, REFRESH, "pat-1"]) {
        expect(r.stdout + r.stderr).not.toContain(secret);
      }
    }
  }
  expect(requests).toEqual([]);
});

test("status on a damaged store fails TOKEN_STORE_UNREADABLE, with a hint running logout", async () => {
  const home = await scratch();
  await storeTokens(home, `{"accessToken":"${ACCESS}"`);
  const r = await cli.run(["auth", "status"], { env: { XDG_CONFIG_HOME: home } });
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
  expect(r.error?.hint).toContain("Run: acme auth logout");
  expect(r.stderr).not.toContain(ACCESS);
});

test("status reads the scope a Device Grant's token answer granted", async () => {
  const { home, time, provider, run } = await setUp({ scope: "read" });
  await run();
  provider.approve();
  expect((await run()).data).toEqual({ state: "signed-in" });
  const r = await cli.run(["auth", "status"], {
    env: { XDG_CONFIG_HOME: home },
    clock: time.clock,
  });
  expect(r.data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    expiresAt: expect.any(String),
    scope: "read",
  });
});

test.each([
  ["no scope", undefined],
  ["an empty scope, as a GitHub App token gets", ""],
])("status reads no scope for a token answer with %s", async (_kind, scope) => {
  const { home, time, provider, run } = await setUp(scope === undefined ? {} : { scope });
  await run();
  provider.approve();
  expect((await run()).data).toEqual({ state: "signed-in" });
  const r = await cli.run(["auth", "status"], {
    env: { XDG_CONFIG_HOME: home },
    clock: time.clock,
  });
  expect(r.data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    expiresAt: expect.any(String),
  });
});
