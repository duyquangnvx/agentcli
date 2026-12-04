import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, deviceGrant } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { ALICE, setUpAccounts } from "./accounts-fixture.ts";
import {
  EPOCH_MS,
  fakeClock,
  PROD,
  PROD_ENDPOINTS,
  SERVER_ENV,
  scratch,
  storeTokens,
  TOKEN_ENV,
} from "./fixture.ts";
import { fakeProvider } from "./provider.ts";

const HOUR_MS = 3_600_000;

const acmeWith = (scopeHint?: (missing: readonly string[]) => string) => {
  const { login, logout, status, auth } = oauth({
    env: z.object({
      [SERVER_ENV]: z.string().default(PROD).describe("The sign-in server's origin"),
    }),
    grant: (env) =>
      deviceGrant({
        clientId: "acme-cli",
        scope: "read write",
        metadata: {
          tokenEndpoint: `${env[SERVER_ENV]}/token`,
          deviceAuthorizationEndpoint: `${env[SERVER_ENV]}/device`,
          revocationEndpoint: `${env[SERVER_ENV]}/revoke`,
        },
      }),
    tokenEnv: TOKEN_ENV,
    tokenStore: "file",
    ...(scopeHint === undefined ? {} : { scopeHint }),
  });
  const planned: string[] = [];
  const read = defineCommand({
    description: "Read.",
    input: z.object({}),
    uses: { auth },
    requires: [auth.requiring({ scope: ["read"] })],
    run: () => ({ ran: true }),
  });
  const change = defineCommand({
    description: "Change.",
    input: z.object({}),
    output: z.object({ ran: z.boolean() }),
    effect: "write",
    uses: { auth },
    requires: [auth.requiring({ scope: ["read", "write"] })],
    plan: () => {
      planned.push("change");
      return {};
    },
    apply: () => ({ ran: true }),
  });
  const cli = createCli({
    name: "acme",
    version: "1.0.0",
    commands: { auth: { login, logout, status }, read, change },
  });
  return { cli, planned };
};

const setUp = async (stored: { scope?: string; expiresInMs?: number } = {}) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const { expiresInMs = HOUR_MS, ...rest } = stored;
  await storeTokens(home, {
    accessToken: "secret-access-old",
    refreshToken: "secret-refresh-old",
    expiresAt: EPOCH_MS + expiresInMs,
    id: "set-1",
    afterRejection: false,
    server: PROD,
    data: PROD_ENDPOINTS,
    ...rest,
  });
  return { home, time, provider };
};

test("a command whose scope the sign-in was granted runs; one needing a scope it lacks fails SCOPE_NOT_GRANTED before plan, in a dry run too", async () => {
  const { home, time, provider } = await setUp({ scope: "read profile" });
  const { cli, planned } = acmeWith();
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock: time.clock });

  expect((await run(["read"])).data).toEqual({ ran: true });
  for (const argv of [
    ["change", "--server", PROD],
    ["change", "--server", PROD, "--dry-run"],
  ]) {
    const r = await run(argv);
    expect(r.exitCode).toBe(5);
    expect(r.error).toMatchObject({
      code: "SCOPE_NOT_GRANTED",
      hint: "Run: acme auth login, and approve the scope write.",
      details: { needed: ["read", "write"], missing: ["write"], granted: ["read", "profile"] },
    });
  }
  expect(planned).toEqual([]);
});

test("with Accounts, SCOPE_NOT_GRANTED names the Account --account picked", async () => {
  const { run, signIn } = await setUpAccounts({ scope: "read" });
  await signIn(ALICE);
  const r = await run(["upload", "--account", ALICE.key]);
  expect(r.error).toMatchObject({
    code: "SCOPE_NOT_GRANTED",
    details: { needed: ["upload"], missing: ["upload"], granted: ["read"], account: ALICE.key },
  });
});

test("a refresh that narrows the scope makes the call fail SCOPE_NOT_GRANTED", async () => {
  const { home, time, provider } = await setUp({ scope: "read write", expiresInMs: 30_000 });
  provider.answerRefreshes({
    status: 200,
    body: JSON.stringify({ access_token: "secret-access-r1", token_type: "Bearer", scope: "read" }),
  });
  const { cli } = acmeWith();
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock: time.clock });
  const r = await run(["change", "--server", PROD]);
  expect(provider.refreshes()).toHaveLength(1);
  expect(r.error).toMatchObject({ code: "SCOPE_NOT_GRANTED", details: { missing: ["write"] } });
  expect((await run(["read"])).exitCode).toBe(0);
});

test("a token from the environment, and a stored set with no scope, run unchecked", async () => {
  const { home, time, provider } = await setUp();
  const { cli } = acmeWith();
  const options = { fetch: provider.fetch, clock: time.clock };
  expect(
    (await cli.run(["change", "--server", PROD], { ...options, env: { XDG_CONFIG_HOME: home } }))
      .data,
  ).toEqual({
    ran: true,
  });
  const fromEnv = await cli.run(["change", "--server", PROD], {
    ...options,
    env: { XDG_CONFIG_HOME: home, [TOKEN_ENV]: "secret-env-token" },
  });
  expect(fromEnv.data).toEqual({ ran: true });
});

test("oauth's scopeHint writes the hint from the missing scope-tokens", async () => {
  const { home, time, provider } = await setUp({ scope: "profile" });
  const given: (readonly string[])[] = [];
  const { cli } = acmeWith((missing) => {
    given.push(missing);
    return `Set ACME_ACCESS=write, then run acme auth login.`;
  });
  const r = await cli.run(["change", "--server", PROD], {
    env: { XDG_CONFIG_HOME: home },
    fetch: provider.fetch,
    clock: time.clock,
  });
  expect(r.error).toMatchObject({
    code: "SCOPE_NOT_GRANTED",
    hint: "Set ACME_ACCESS=write, then run acme auth login.",
  });
  expect(given).toEqual([["read", "write"]]);
});

test("createCli refuses a scope Requirement that is empty, names a token twice, or breaks RFC 6749's grammar", () => {
  const { auth } = oauth({
    env: z.object({}),
    grant: () =>
      deviceGrant({
        clientId: "acme-cli",
        metadata: {
          tokenEndpoint: `${PROD}/token`,
          deviceAuthorizationEndpoint: `${PROD}/device`,
        },
      }),
    tokenEnv: TOKEN_ENV,
  });
  const cliRequiring = (scope: string[]) => () =>
    createCli({
      name: "acme",
      version: "1.0.0",
      commands: {
        go: defineCommand({
          description: "Go.",
          input: z.object({}),
          uses: { auth },
          requires: [auth.requiring({ scope })],
          run: () => ({}),
        }),
      },
    });
  expect(cliRequiring([])).toThrow("name at least one scope-token");
  expect(cliRequiring(["read", "read"])).toThrow("name each scope-token once");
  expect(cliRequiring(['a"b'])).toThrow("a scope-token is one or more of RFC 6749's NQCHAR");
  expect(cliRequiring(["a b"])).toThrow("a scope-token is one or more of RFC 6749's NQCHAR");
  expect(cliRequiring(["repo:status"])).not.toThrow();
});
