import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import { urlOf } from "../fetch-input.ts";
import { authDir, cli, fakeClock, PROD, scratch, SERVER_ENV, storeTokens } from "./fixture.ts";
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
  expect((await signIn(STAGING)).data).toEqual({ state: "signed-in" });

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
  await storeTokens(home, { accessToken: "stored-1", id: "set-1", afterRejection: false }, folder);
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
