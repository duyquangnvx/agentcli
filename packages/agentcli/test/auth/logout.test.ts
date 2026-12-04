import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, deviceGrant } from "../../src/auth/index.ts";
import { type Clock, createCli } from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";
import {
  authDir,
  cli,
  CLI_NAME,
  deviceFile,
  EPOCH_MS,
  fakeClock,
  PROD,
  scratch,
  storeTokens,
  TOKEN_ENV,
} from "./fixture.ts";
import { DEVICE_ENDPOINT, fakeProvider, TOKEN_ENDPOINT } from "./provider.ts";

const LOGOUT = ["auth", "logout"];

const signedIn = {
  id: "set-1",
  accessToken: "secret-access-old",
  refreshToken: "secret-refresh-old",
  expiresAt: EPOCH_MS + 3_600_000,
  afterRejection: false,
};

/** A scratch store, a fake clock and a fake provider on that clock. */
const setUp = async () => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const run = (argv: readonly string[] = LOGOUT) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock: time.clock });
  const stored = (name: string): boolean => existsSync(join(authDir(home), name));
  return { home, provider, run, stored };
};

test("logout --dry-run returns { revoke, clear } and sends no request", async () => {
  const { home, provider, run, stored } = await setUp();
  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: false });

  await storeTokens(home, signedIn);
  const r = await run([...LOGOUT, "--dry-run"]);
  expect([r.exitCode, r.data]).toEqual([0, { revoke: true, clear: true }]);
  expect(r.stdout + r.stderr).not.toContain("secret-");
  expect(provider.requests).toEqual([]);
  expect(stored("tokens.json")).toBe(true);
});

/** Writes a pending flow's device.json beside whatever the store holds. */
const storeFlow = async (home: string): Promise<void> => {
  await mkdir(authDir(home), { recursive: true });
  await writeFile(
    join(authDir(home), "device.json"),
    JSON.stringify(
      deviceFile({
        deviceCode: "secret-device-code-1",
        userCode: "USER-1",
        verificationUri: "https://id.example.com/activate",
        expiresAt: EPOCH_MS + 900_000,
        interval: 5,
      }),
    ),
  );
};

test("logout revokes the refresh token with token_type_hint and clears both files; run twice, it succeeds twice", async () => {
  const { home, provider, run, stored } = await setUp();
  await storeTokens(home, signedIn);
  await storeFlow(home);

  const first = await run();
  expect([first.exitCode, first.data]).toEqual([0, { revoked: true, cleared: true }]);
  expect(provider.revocations().map(({ method, body }) => ({ method, body }))).toEqual([
    {
      method: "POST",
      body: {
        token: "secret-refresh-old",
        token_type_hint: "refresh_token",
        client_id: "acme-cli",
      },
    },
  ]);
  expect(first.stdout + first.stderr).not.toContain("secret-");
  expect([stored("tokens.json"), stored("device.json")]).toEqual([false, false]);

  const second = await run();
  expect([second.exitCode, second.data]).toEqual([0, { revoked: false, cleared: false }]);
  expect(provider.revocations()).toHaveLength(1);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: PROD });
});

test("with no refresh token stored, logout revokes the access token", async () => {
  const { home, provider, run, stored } = await setUp();
  const { refreshToken: _, ...withoutRefresh } = signedIn;
  await storeTokens(home, withoutRefresh);
  const r = await run();
  expect(r.data).toEqual({ revoked: true, cleared: true });
  expect(provider.revocations().map(({ body }) => body)).toEqual([
    { token: "secret-access-old", token_type_hint: "access_token", client_id: "acme-cli" },
  ]);
  expect(stored("tokens.json")).toBe(false);
});

test("a Token Set signed in without a revocationEndpoint is only cleared, also when the env now gives one", async () => {
  const { home, provider, run, stored } = await setUp();
  await storeTokens(home, { ...signedIn, data: { tokenEndpoint: TOKEN_ENDPOINT } });
  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  expect((await run()).data).toEqual({ revoked: false, cleared: true });
  expect(provider.requests).toEqual([]);
  expect(stored("tokens.json")).toBe(false);
});

test("without revocationEndpoint, login and logout sign in and out without revoking", async () => {
  const { login, logout } = oauth({
    env: z.object({}),
    grant: () =>
      deviceGrant({
        clientId: "acme-cli",
        metadata: { tokenEndpoint: TOKEN_ENDPOINT, deviceAuthorizationEndpoint: DEVICE_ENDPOINT },
      }),
    tokenEnv: TOKEN_ENV,
    tokenStore: "file",
  });
  const plain = createCli({ name: CLI_NAME, version: "1.0.0", commands: { login, logout } });
  const { home, provider, stored } = await setUp();
  const options = {
    env: { XDG_CONFIG_HOME: home },
    fetch: provider.fetch,
    clock: fakeClock().clock,
  };
  await plain.run(["login"], options);
  provider.approve();
  expect((await plain.run(["login"], options)).data).toEqual({ state: "signed-in", server: PROD });
  const signingIn = provider.requests.length;
  expect((await plain.run(["logout", "--dry-run"], options)).data).toEqual({
    revoke: false,
    clear: true,
  });
  const r = await plain.run(["logout"], options);
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toHaveLength(signingIn);
  expect(stored("tokens.json")).toBe(false);
});

test.each([
  ["cannot connect", "unreachable", "could not connect"],
  ["answers 503", { status: 503, body: "" }, "answered 503"],
  ["answers 400", { status: 400, body: '{"error":"unsupported_token_type"}' }, "answered 400"],
] as const)(
  "a revocation that %s is logged and the store is still cleared",
  async (_, answer, logged) => {
    const { home, provider, run, stored } = await setUp();
    await storeTokens(home, signedIn);
    await storeFlow(home);
    provider.answerRevocations(answer);
    const r = await run();
    expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
    expect(r.stderr).toContain("The provider did not revoke the token");
    expect(r.stderr).toContain(logged);
    expect(r.stdout + r.stderr).not.toContain("secret-");
    expect([stored("tokens.json"), stored("device.json")]).toEqual([false, false]);
  },
);

test.each([
  ["a corrupt tokens.json", "tokens.json", "{ secret-access-old"],
  ["a tokens.json of the wrong shape", "tokens.json", '{"accessToken":"secret-access-old"}'],
  ["a corrupt device.json", "device.json", "{ secret-device-code"],
])("%s is cleared without revoking", async (_, name, contents) => {
  const { home, provider, run, stored } = await setUp();
  await mkdir(authDir(home), { recursive: true });
  await writeFile(join(authDir(home), name), contents);
  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toEqual([]);
  expect(r.stdout + r.stderr).not.toContain("secret-");
  expect(stored(name)).toBe(false);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: PROD });
});

test("a symlink in place of the store folder is removed without touching its target, and not revoked from", async () => {
  const { home, provider, run } = await setUp();
  const elsewhere = await scratch();
  await storeTokens(elsewhere, signedIn);
  await mkdir(join(authDir(home), ".."), { recursive: true });
  await symlink(authDir(elsewhere), authDir(home));
  expect((await run(["auth", "status"])).error?.code).toBe("TOKEN_STORE_UNREADABLE");

  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toEqual([]);
  expect(existsSync(authDir(home))).toBe(false);
  expect(existsSync(join(authDir(elsewhere), "tokens.json"))).toBe(true);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: PROD });
});

test("a symlink in place of auth/ is removed without touching its target, and not revoked from", async () => {
  const { home, provider, run } = await setUp();
  const elsewhere = await scratch();
  await storeTokens(elsewhere, signedIn);
  const linked = join(authDir(home), "..");
  await mkdir(join(linked, ".."), { recursive: true });
  await symlink(join(authDir(elsewhere), ".."), linked);
  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toEqual([]);
  expect(existsSync(linked)).toBe(false);
  expect(existsSync(join(authDir(elsewhere), "tokens.json"))).toBe(true);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: PROD });
});

test("a symlinked tokens.json is a damaged store: logout removes the link without revoking, and its target is untouched", async () => {
  const { home, provider, run, stored } = await setUp();
  const target = await storeTokens(await scratch(), signedIn);
  const before = await readFile(target, "utf8");
  await mkdir(authDir(home), { recursive: true });
  await symlink(target, join(authDir(home), "tokens.json"));
  expect((await run(["auth", "status"])).error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect((await run(["token"])).error?.code).toBe("TOKEN_STORE_UNREADABLE");

  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toEqual([]);
  expect(stored("tokens.json")).toBe(false);
  expect(await readFile(target, "utf8")).toBe(before);
});

test("a symlinked config folder is followed: the sign-in stored through it is read and cleared", async () => {
  const { home, provider, run } = await setUp();
  const elsewhere = await scratch();
  await symlink(elsewhere, join(home, CLI_NAME));
  await storeTokens(home, signedIn);
  expect((await run(["auth", "status"])).data).toMatchObject({ signedIn: true, source: "store" });
  expect((await run()).data).toEqual({ revoked: true, cleared: true });
  expect(provider.revocations()).toHaveLength(1);
  expect(existsSync(join(elsewhere, "auth", "tokens.json"))).toBe(false);
});

test("a valid tokens.json beside a corrupt device.json is a damaged store: cleared without revoking", async () => {
  const { home, provider, run, stored } = await setUp();
  await storeTokens(home, signedIn);
  await writeFile(join(authDir(home), "device.json"), "{ damaged");
  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toEqual([]);
  expect([stored("tokens.json"), stored("device.json")]).toEqual([false, false]);
});

test("a directory named tokens.json is moved aside within auth/, logged, with its contents kept, and the rest cleared", async () => {
  const { home, provider, run, stored } = await setUp();
  const dir = join(authDir(home), "tokens.json");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "keep.txt"), "kept");
  await writeFile(join(authDir(home), "device.json"), "{ damaged");
  expect((await run([...LOGOUT, "--dry-run"])).data).toEqual({ revoke: false, clear: true });

  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(provider.requests).toEqual([]);
  expect([stored("tokens.json"), stored("device.json")]).toEqual([false, false]);
  const aside = (await readdir(authDir(home))).filter((name) =>
    /^\.tokens\.json-damaged-[0-9a-f-]{36}$/.test(name),
  );
  expect(aside).toHaveLength(1);
  const moved = join(authDir(home), aside[0] ?? "");
  expect(await readFile(join(moved, "keep.txt"), "utf8")).toBe("kept");
  expect(r.stderr).toContain(moved);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: PROD });
});

test.skipIf(process.platform !== "darwin")(
  "a wrong-type entry that cannot be moved aside fails TOKEN_STORE_UNREADABLE with a hint naming the folder",
  async () => {
    const { home, run } = await setUp();
    const dir = join(authDir(home), "device.json");
    await mkdir(dir, { recursive: true });
    expect(spawnSync("chflags", ["uchg", dir]).status).toBe(0);
    try {
      const r = await run();
      expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
      expect(r.error?.hint).toContain(authDir(home));
      expect(existsSync(dir)).toBe(true);
    } finally {
      spawnSync("chflags", ["nouchg", dir]);
    }
  },
);

test("a refresh token logout revoked is refused afterwards", async () => {
  const { home, provider, run } = await setUp();
  await storeTokens(home, signedIn);
  await run();
  await storeTokens(home, { ...signedIn, expiresAt: EPOCH_MS - 1 });
  const r = await run(["token"]);
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(provider.refreshes()).toHaveLength(1);
});

const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));

test("a logout in another process while a login's approving poll is on its way reports cleared, and that login then fails LOGIN_CANCELLED without writing tokens.json", async () => {
  const { home, provider, run, stored } = await setUp();
  await run(["auth", "login"]);
  provider.approve();
  let logout: unknown;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await provider.fetch(input, init);
    if (urlOf(input) === TOKEN_ENDPOINT) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--conditions=source", bin, ...LOGOUT],
        { env: { ...process.env, XDG_CONFIG_HOME: home } },
      );
      logout = JSON.parse(stdout);
    }
    return response;
  };
  const r = await cli.run(["auth", "login"], {
    env: { XDG_CONFIG_HOME: home },
    fetch,
    clock: fakeClock().clock,
  });
  expect(logout).toEqual({ revoked: false, cleared: true });
  expect([r.exitCode, r.error?.code]).toEqual([1, "LOGIN_CANCELLED"]);
  expect(r.error?.hint).toContain("login again");
  expect(stored("tokens.json")).toBe(false);
  expect(stored("device.json")).toBe(false);
});

test.each(["expired_token", "authorization_pending", "slow_down"] as const)(
  "a login whose poll gets %s after a logout cleared its flow fails LOGIN_CANCELLED, polls no more, and writes nothing",
  async (answer) => {
    const { home, provider, run, stored } = await setUp();
    await run(["auth", "login"]);
    provider.answerPolls(answer);
    let logout: unknown;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await provider.fetch(input, init);
      if (urlOf(input) === TOKEN_ENDPOINT && logout === undefined) logout = (await run()).data;
      return response;
    };
    const r = await cli.run(["auth", "login"], {
      env: { XDG_CONFIG_HOME: home },
      fetch,
      clock: fakeClock().clock,
    });
    expect(logout).toEqual({ revoked: false, cleared: true });
    expect([r.exitCode, r.error?.code]).toEqual([1, "LOGIN_CANCELLED"]);
    expect(provider.polls()).toHaveLength(1);
    expect(provider.deviceRequests()).toHaveLength(1);
    expect(stored("device.json")).toBe(false);
    expect(stored("tokens.json")).toBe(false);
  },
);

test("a logout that runs while an approved login waits for the lock to store its set makes that login fail LOGIN_CANCELLED without writing tokens.json", async () => {
  const { home, provider, run, stored } = await setUp();
  await run(["auth", "login"]);
  provider.approve();
  const lock = join(authDir(home), "lock.json");
  const time = fakeClock();
  let logout: unknown;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await provider.fetch(input, init);
    if (urlOf(input) === TOKEN_ENDPOINT) {
      await writeFile(
        lock,
        JSON.stringify({ pid: process.pid, takenAt: time.clock.now(), id: "other-call" }),
      );
    }
    return response;
  };
  const clock: Clock = {
    now: time.clock.now,
    sleep: async (ms, signal) => {
      if (logout === undefined && existsSync(lock)) {
        await rm(lock);
        logout = (await run()).data;
      }
      await time.clock.sleep(ms, signal);
    },
  };
  const r = await cli.run(["auth", "login"], { env: { XDG_CONFIG_HOME: home }, fetch, clock });
  expect(logout).toEqual({ revoked: false, cleared: true });
  expect([r.exitCode, r.error?.code]).toEqual([1, "LOGIN_CANCELLED"]);
  expect(stored("tokens.json")).toBe(false);
});
