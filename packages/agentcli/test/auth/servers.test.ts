import { existsSync } from "node:fs";
import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, deviceGrant } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";
import {
  authDir,
  cli,
  deviceFile,
  fakeClock,
  PROD,
  scratch,
  SERVER_ENV,
  storeTokens,
} from "./fixture.ts";
import { fakeProvider } from "./provider.ts";

const STAGING = "https://id.staging.example.com";
const LOOPBACK = "http://127.0.0.1:8080";

const fakeServers = (origins: readonly string[]) => {
  const time = fakeClock();
  const providers = new Map(origins.map((origin) => [origin, fakeProvider(time.clock)]));
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(urlOf(input));
    const provider = providers.get(url.origin);
    if (provider === undefined) return new Response("not found", { status: 404 });
    return provider.fetch(`${PROD}${url.pathname}`, init);
  };
  const at = (origin: string) => {
    const provider = providers.get(origin);
    if (provider === undefined) throw new Error(`No fake server at ${origin}.`);
    return provider;
  };
  return { time, fetch, at };
};

const setUp = async (origins: readonly string[] = [PROD, STAGING]) => {
  const home = await scratch();
  const servers = fakeServers(origins);
  const run = (argv: readonly string[], server?: string) =>
    cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, ...(server === undefined ? {} : { [SERVER_ENV]: server }) },
      fetch: servers.fetch,
      clock: servers.time.clock,
    });
  const signIn = async (server: string) => {
    await run(["auth", "login"], server);
    servers.at(server).approve();
    return run(["auth", "login"], server);
  };
  return { home, servers, run, signIn };
};

test("signing in to one server leaves another signed out, and each call sends the token of the server its env picks", async () => {
  const { run, signIn } = await setUp();
  expect((await signIn(STAGING)).data).toEqual({ state: "signed-in", server: STAGING });

  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: PROD });
  expect((await run(["token"])).error?.code).toBe("AUTH_REQUIRED");
  expect((await run(["auth", "status"], STAGING)).data).toMatchObject({
    signedIn: true,
    source: "store",
    server: STAGING,
  });
  expect((await run(["token"], STAGING)).data).toEqual({ token: "secret-access-1" });
});

test("each server's Token Set lives in its own folder under auth/, named from its token endpoint's origin", async () => {
  const { home, signIn } = await setUp([PROD, LOOPBACK]);
  await signIn(LOOPBACK);
  expect(existsSync(join(authDir(home, "http_127.0.0.1_8080"), "tokens.json"))).toBe(true);
  expect(existsSync(authDir(home))).toBe(false);
  await signIn(PROD);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(true);
});

test("logout signs out of the server its env picks only", async () => {
  const { run, signIn } = await setUp();
  await signIn(PROD);
  await signIn(STAGING);
  expect((await run(["auth", "logout"], STAGING)).data).toEqual({ revoked: true, cleared: true });
  expect((await run(["auth", "status"], STAGING)).data).toEqual({
    signedIn: false,
    server: STAGING,
  });
  expect((await run(["token"])).data).toEqual({ token: "secret-access-1" });
});

test("a Token Set stored for one server is never sent to another, nor refreshed there", async () => {
  const { home, servers, run } = await setUp();
  await storeTokens(home, {
    accessToken: "secret-access-prod",
    refreshToken: "secret-refresh-prod",
    expiresAt: servers.time.clock.now() - 1,
    id: "set-1",
    afterRejection: false,
  });
  expect((await run(["token"], STAGING)).error?.code).toBe("AUTH_REQUIRED");
  expect(servers.at(STAGING).requests).toEqual([]);
});

test.each([
  ["https://id.example.com:8443", "https_id.example.com_8443"],
  ["http://[::1]:8080", "http_[--1]_8080"],
  ["http://localhost", "http_localhost"],
  ["https://my_host.example.com", "https_my%5Fhost.example.com"],
])("the server at %s keeps its Token Set in auth/%s", async (origin, folder) => {
  const home = await scratch();
  await storeTokens(
    home,
    {
      accessToken: "stored-1",
      id: "set-1",
      afterRejection: false,
      server: origin,
      data: { tokenEndpoint: `${origin}/token` },
    },
    folder,
  );
  const r = await cli.run(["token"], { env: { XDG_CONFIG_HOME: home, [SERVER_ENV]: origin } });
  expect(r.data).toEqual({ token: "stored-1" });
});

test("a loopback server may send an http verification URI on its own host", async () => {
  const verificationUri = `${LOOPBACK}/activate`;
  const fetch: typeof globalThis.fetch = async () =>
    Response.json({
      device_code: "secret-device-code-1",
      user_code: "USER-1",
      verification_uri: verificationUri,
      expires_in: 900,
    });
  const r = await cli.run(["auth", "login"], {
    env: { XDG_CONFIG_HOME: await scratch(), [SERVER_ENV]: LOOPBACK },
    fetch,
    clock: fakeClock().clock,
  });
  expect(r.data).toMatchObject({ state: "pending", userCode: "USER-1", verificationUri });
});

const HOUR_MS = 3_600_000;

const split = oauth({
  env: z.object({
    ACME_REVOKE: z.string().default(PROD).describe("The revocation server's origin"),
    ACME_TOKEN_PATH: z.string().default("/token").describe("The token endpoint's path"),
  }),
  grant: (env) =>
    deviceGrant({
      clientId: "acme-cli",
      metadata: {
        tokenEndpoint: `${PROD}${env.ACME_TOKEN_PATH}`,
        deviceAuthorizationEndpoint: `${PROD}/device`,
        revocationEndpoint: `${env.ACME_REVOKE}/revoke`,
      },
    }),
  tokenEnv: "ACME_TOKEN",
  tokenStore: "file",
});

const splitCli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    login: split.login,
    logout: split.logout,
    token: defineCommand({
      description: "Return the token.",
      input: z.object({}),
      uses: { auth: split.auth },
      run: async (_input, ctx) => ({ token: await ctx.auth.token() }),
    }),
  },
});

const signedInToSplit = async () => {
  const home = await scratch();
  const servers = fakeServers([PROD, STAGING]);
  const run = (argv: readonly string[], env: Readonly<Record<string, string>> = {}) =>
    splitCli.run(argv, {
      env: { XDG_CONFIG_HOME: home, ...env },
      fetch: servers.fetch,
      clock: servers.time.clock,
    });
  await run(["login"]);
  servers.at(PROD).approve();
  expect((await run(["login"])).data).toEqual({ state: "signed-in", server: PROD });
  return { servers, run };
};

test("logout revokes a Token Set at the revocation endpoint it was signed in with, never at one the env now names elsewhere", async () => {
  const { servers, run } = await signedInToSplit();
  const r = await run(["logout"], { ACME_REVOKE: STAGING });
  expect(r.data).toEqual({ revoked: true, cleared: true });
  expect(servers.at(STAGING).requests).toEqual([]);
  expect(
    servers
      .at(PROD)
      .revocations()
      .map(({ body }) => body.token),
  ).toEqual(["secret-refresh-1"]);
});

test("a Token Set is refreshed at the token endpoint it was signed in with, also when the env now names another", async () => {
  const { servers, run } = await signedInToSplit();
  servers.time.pass(HOUR_MS);
  const r = await run(["token"], { ACME_TOKEN_PATH: "/elsewhere" });
  expect(r.data).toEqual({ token: "secret-access-r1" });
  expect(servers.at(PROD).refreshes()).toHaveLength(1);
});

const longHost = (last: string): string =>
  ["a".repeat(63), "b".repeat(63), "c".repeat(63), `${"d".repeat(60)}${last}`].join(".");

test("a server whose host is as long as DNS allows gets a store folder of at most 100 characters, distinct from a host that differs only in its last character", async () => {
  const first = `https://${longHost("1")}`;
  const second = `https://${longHost("2")}`;
  const { home, run, signIn } = await setUp([first, second]);
  expect((await signIn(first)).data).toEqual({ state: "signed-in", server: first });
  expect((await run(["auth", "status"], first)).data).toMatchObject({ signedIn: true });
  expect((await run(["auth", "status"], second)).data).toEqual({
    signedIn: false,
    server: second,
  });
  for (const name of await readdir(join(authDir(home), ".."))) {
    expect(name.length).toBeLessThanOrEqual(100);
  }
});

const STAGING_FOLDER = "https_id.staging.example.com";

test("a Token Set in a server's folder that records another origin's token endpoint is unreadable, and nothing is sent there", async () => {
  const { home, servers, run } = await setUp();
  await storeTokens(home, {
    accessToken: "secret-access-prod",
    refreshToken: "secret-refresh-prod",
    expiresAt: servers.time.clock.now() - 1,
    id: "set-1",
    afterRejection: false,
    data: { tokenEndpoint: `${STAGING}/token`, revocationEndpoint: `${STAGING}/revoke` },
  });
  expect((await run(["token"])).error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect((await run(["auth", "status"])).error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect((await run(["auth", "logout"])).data).toEqual({ revoked: false, cleared: true });
  expect(servers.at(STAGING).requests).toEqual([]);
  expect(servers.at(PROD).requests).toEqual([]);
});

test("a prod Token Set copied into staging's folder is unreadable there, and its token never reaches a command against staging", async () => {
  const { home, servers, run } = await setUp();
  await storeTokens(
    home,
    { accessToken: "secret-access-prod", id: "set-1", afterRejection: false },
    STAGING_FOLDER,
  );
  const r = await run(["token"], STAGING);
  expect(r.error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect(r.stdout + r.stderr).not.toContain("secret-access-prod");
  expect(servers.at(STAGING).requests).toEqual([]);
});

test("a pending sign-in polls the token endpoint it started with, also when the env now names another path", async () => {
  const { servers, run } = await signedInToSplit();
  await run(["logout"]);
  expect((await run(["login"])).data).toMatchObject({ state: "pending" });
  servers.at(PROD).approve();
  const r = await run(["login"], { ACME_TOKEN_PATH: "/alternate-token" });
  expect(r.data).toEqual({ state: "signed-in", server: PROD });
  expect(servers.at(PROD).requests.filter(({ url }) => url.endsWith("/alternate-token"))).toEqual(
    [],
  );
});

test("a sign-in records the revocation endpoint its flow started with, not one the env names when it is approved", async () => {
  const { servers, run } = await signedInToSplit();
  await run(["logout"]);
  await run(["login"]);
  servers.at(PROD).approve();
  expect((await run(["login"], { ACME_REVOKE: STAGING })).data).toEqual({
    state: "signed-in",
    server: PROD,
  });
  expect((await run(["logout"], { ACME_REVOKE: STAGING })).data).toEqual({
    revoked: true,
    cleared: true,
  });
  expect(servers.at(STAGING).requests).toEqual([]);
  expect(servers.at(PROD).revocations()).toHaveLength(2);
});

test.each(["tokens.json", "device.json"])(
  "a %s whose recorded token endpoint is not a URL is a damaged store that login refuses and logout clears",
  async (file) => {
    const { home, servers, run } = await setUp();
    const data = { tokenEndpoint: "not a url" };
    const contents =
      file === "tokens.json"
        ? { accessToken: "secret-access-1", id: "set-1", afterRejection: false, data }
        : deviceFile({
            deviceCode: "secret-device-code-1",
            userCode: "USER-1",
            verificationUri: `${PROD}/activate`,
            expiresAt: servers.time.clock.now() + 900_000,
            interval: 5,
            data,
          });
    const path = await storeTokens(home, contents);
    if (file === "device.json") await rename(path, join(authDir(home), "device.json"));
    expect((await run(["auth", "login"])).error?.code).toBe("TOKEN_STORE_UNREADABLE");
    expect((await run(["auth", "logout", "--dry-run"])).data).toEqual({
      revoke: false,
      clear: true,
    });
    expect((await run(["auth", "logout"])).data).toEqual({ revoked: false, cleared: true });
    expect(await readdir(authDir(home))).toEqual([]);
    expect(servers.at(PROD).requests).toEqual([]);
  },
);

test("a pending login names its server and says to re-run with the same environment, and its next carries no env", async () => {
  const { run } = await setUp();
  const r = await run(["auth", "login"], STAGING);
  expect(r.data).toMatchObject({ state: "pending", server: STAGING });
  expect(r.data).toHaveProperty("hint", expect.stringContaining(SERVER_ENV));
  expect(r.next).toEqual({ command: "acme auth login" });
  expect(r.stdout + r.stderr).not.toContain(`${SERVER_ENV}=`);
});

const customStatus = (grant: { readonly server: string; readonly issuer?: string }) => {
  const base = deviceGrant({
    clientId: "acme-cli",
    metadata: {
      tokenEndpoint: `${PROD}/token`,
      deviceAuthorizationEndpoint: `${PROD}/device`,
    },
  });
  const { status } = oauth({
    env: z.object({}),
    grant: () => ({ ...base, ...grant }),
    tokenEnv: "ACME_TOKEN",
    tokenStore: "file",
  });
  return createCli({ name: "acme", version: "1.0.0", commands: { auth: { status } } });
};

test("a Grant without an issuer is its server's origin, whatever path its server has", async () => {
  const home = await scratch();
  await storeTokens(home, { accessToken: "stored-1", id: "set-1", afterRejection: false });

  const r = await customStatus({ server: `${PROD}/oauth/token` }).run(["auth", "status"], {
    env: { XDG_CONFIG_HOME: home },
  });

  expect(r.data).toMatchObject({ signedIn: true, server: PROD });
});

test("a Grant with an issuer is that issuer, path included, in place of its server", async () => {
  const issuer = `${PROD}/realms/a`;

  const r = await customStatus({ server: PROD, issuer }).run(["auth", "status"], {
    env: { XDG_CONFIG_HOME: await scratch() },
  });

  expect(r.data).toEqual({ signedIn: false, server: issuer });
});
