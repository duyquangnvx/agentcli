import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, rfc8628 } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { cli, fakeClock, PROD, scratch, SERVER_ENV, TOKEN_ENV } from "./fixture.ts";
import { fakeProvider } from "./provider.ts";

const STAGING = "https://id.staging.example.com";
const SERVERS = { prod: PROD, staging: STAGING };

const namedCli = (serverName: (env: { [SERVER_ENV]: "prod" | "staging" }) => string) => {
  const { login, logout, status, auth } = oauth({
    env: z.object({
      [SERVER_ENV]: z.enum(["prod", "staging"]).default("prod").describe("The server to call"),
    }),
    grant: (env) =>
      rfc8628({
        clientId: "acme-cli",
        metadata: {
          tokenEndpoint: `${SERVERS[env[SERVER_ENV]]}/token`,
          deviceAuthorizationEndpoint: `${SERVERS[env[SERVER_ENV]]}/device`,
        },
      }),
    serverName,
    tokenEnv: TOKEN_ENV,
    tokenStore: "file",
  });
  return createCli({
    name: "acme",
    version: "1.0.0",
    commands: {
      auth: { login, logout, status },
      change: defineCommand({
        description: "Change something.",
        input: z.object({}),
        output: z.object({ planned: z.boolean() }),
        effect: "write",
        uses: { auth },
        plan: () => ({ planned: true }),
        apply: (planned) => planned,
      }),
    },
  });
};

const named = namedCli((env) => env[SERVER_ENV]);

const runIn = async (server: "prod" | "staging") => {
  const env = { XDG_CONFIG_HOME: await scratch(), [SERVER_ENV]: server, [TOKEN_ENV]: "pat-1" };
  return (argv: readonly string[]) => named.run(argv, { env });
};

test.each(["staging", "STAGING", "Staging", STAGING])(
  "--server %s restates the Server named staging",
  async (server) => {
    const run = await runIn("staging");
    expect((await run(["change", "--server", server])).data).toEqual({ planned: true });
  },
);

test.each(["prod", " staging", "staging ", "stag"])(
  "--server %j is not the Server named staging",
  async (server) => {
    const run = await runIn("staging");
    expect((await run(["change", "--server", server])).error?.code).toBe("SERVER_MISMATCH");
  },
);

test("a pending login prints serverName beside server", async () => {
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const env = { XDG_CONFIG_HOME: await scratch() };
  const r = await named.run(["auth", "login"], { env, fetch: provider.fetch, clock: time.clock });
  expect(r.data).toMatchObject({ state: "pending", server: PROD, serverName: "prod" });
  provider.approve();
  const done = await named.run(["auth", "login"], {
    env,
    fetch: provider.fetch,
    clock: time.clock,
  });
  expect(done.data).toEqual({ state: "signed-in", server: PROD, serverName: "prod" });
});

test("a signed-in login prints server, and no serverName on a CLI without one", async () => {
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const env = { XDG_CONFIG_HOME: await scratch() };
  await cli.run(["auth", "login"], { env, fetch: provider.fetch, clock: time.clock });
  provider.approve();
  const done = await cli.run(["auth", "login"], { env, fetch: provider.fetch, clock: time.clock });
  expect(done.data).toEqual({ state: "signed-in", server: PROD });
});

test("status prints serverName beside server, signed in or not", async () => {
  const home = await scratch();
  expect((await named.run(["auth", "status"], { env: { XDG_CONFIG_HOME: home } })).data).toEqual({
    signedIn: false,
    server: PROD,
    serverName: "prod",
  });
  const withToken = { XDG_CONFIG_HOME: home, [SERVER_ENV]: "staging", [TOKEN_ENV]: "pat-1" };
  expect((await named.run(["auth", "status"], { env: withToken })).data).toEqual({
    signedIn: true,
    server: STAGING,
    serverName: "staging",
    source: "env",
  });
});

test("a CLI without serverName prints no serverName", async () => {
  const env = { XDG_CONFIG_HOME: await scratch() };
  expect((await cli.run(["auth", "status"], { env })).data).toEqual({
    signedIn: false,
    server: PROD,
  });
});

test("a serverName that returns an empty string fails the call as INTERNAL", async () => {
  const env = { XDG_CONFIG_HOME: await scratch(), [TOKEN_ENV]: "pat-1" };
  const r = await namedCli(() => "").run(["change", "--server", PROD], { env });
  expect([r.exitCode, r.error?.code]).toEqual([1, "INTERNAL"]);
});

test("SERVER_REQUIRED and SERVER_MISMATCH name the picked Server by name and origin", async () => {
  const run = await runIn("staging");
  const required = await run(["change"]);
  expect(required.error?.code).toBe("SERVER_REQUIRED");
  expect(required.error?.message).toContain(`the environment picks staging (${STAGING})`);
  const mismatch = await run(["change", "--server", "prod"]);
  expect(mismatch.error?.code).toBe("SERVER_MISMATCH");
  expect(mismatch.error?.message).toBe(
    `--server names prod, but the environment picks staging (${STAGING}).`,
  );
});
