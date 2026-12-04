import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, deviceGrant } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";
import { scratch, storeTokens } from "./fixture.ts";

const API = "https://api.example.com/me";
const ORIGINS = {
  dev: "https://id.dev.example.com",
  prod: "https://id.example.com",
  local: "http://127.0.0.1:8080",
} as const;
const DEV_TOKEN = "ACME_DEV_TOKEN";
const PROD_TOKEN = "ACME_PROD_TOKEN";
const UNAUTHORIZED = 401;

const acmeAuth = (accounts: boolean) =>
  oauth({
    env: z.object({
      ACME_SERVER: z.enum(["dev", "prod", "local"]).default("dev").describe("The Server to act on"),
    }),
    grant: (env) =>
      deviceGrant({
        clientId: "acme-cli",
        metadata: {
          tokenEndpoint: `${ORIGINS[env.ACME_SERVER]}/token`,
          deviceAuthorizationEndpoint: `${ORIGINS[env.ACME_SERVER]}/device`,
        },
      }),
    serverName: (env) => env.ACME_SERVER,
    tokenEnv: {
      variables: { [DEV_TOKEN]: "dev", [PROD_TOKEN]: "prod" },
      pick: (env) => {
        if (env.ACME_SERVER === "local") return undefined;
        return env.ACME_SERVER === "prod" ? PROD_TOKEN : DEV_TOKEN;
      },
    },
    tokenStore: "file",
    ...(accounts ? { identify: async () => ({ key: "alice", label: "Alice" }) } : {}),
  });

const servers = acmeAuth(false);

const meCommand = (auth: typeof servers.auth) =>
  defineCommand({
    description: "Read the caller's profile from the API.",
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    uses: { auth },
    run: async (_input, ctx) => {
      const sent = await ctx.auth.token();
      const response = await ctx.fetch(API, { headers: { authorization: `Bearer ${sent}` } });
      if (response.status === UNAUTHORIZED) throw await ctx.auth.rejected(sent);
      return { ok: response.ok };
    },
  });

const acme = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    auth: { login: servers.login, status: servers.status },
    me: meCommand(servers.auth),
  },
});

const setUp = async () => {
  const home = await scratch();
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (urlOf(input) !== API) return new Response("not found", { status: 404 });
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    sent.push(authorization);
    return new Response("{}", { status: authorization === "Bearer bad" ? UNAUTHORIZED : 200 });
  };
  const run = (
    argv: readonly string[],
    env: Readonly<Record<string, string>> = {},
    envFile?: string,
  ) =>
    acme.run(argv, {
      env: { XDG_CONFIG_HOME: home, ...env },
      fetch,
      ...(envFile === undefined ? {} : { envFile }),
    });
  return { home, sent, run };
};

const BOTH = { [DEV_TOKEN]: "dev-pat", [PROD_TOKEN]: "prod-pat" };

test("each call sends the token of the Token Variable for the Server picked, and never another Server's", async () => {
  const { sent, run } = await setUp();
  expect((await run(["me"], BOTH)).data).toEqual({ ok: true });
  expect((await run(["me"], { ...BOTH, ACME_SERVER: "prod" })).data).toEqual({ ok: true });
  expect(sent).toEqual(["Bearer dev-pat", "Bearer prod-pat"]);
});

test("with only another Server's Token Variable set, the call fails AUTH_REQUIRED, sends nothing, and its hint names the picked Server's variable only", async () => {
  const { sent, run } = await setUp();
  const r = await run(["me"], { [PROD_TOKEN]: "prod-pat" });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(sent).toEqual([]);
  expect(r.error?.hint).toContain(DEV_TOKEN);
  expect(r.error?.hint).not.toContain(PROD_TOKEN);
});

test("a Server pick gives no Token Variable reads none: signed out, the call fails AUTH_REQUIRED with a hint naming no variable, and sends nothing", async () => {
  const { sent, run } = await setUp();
  const r = await run(["me"], { ...BOTH, ACME_SERVER: "local" });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toBe("Run: acme auth login");
  expect(sent).toEqual([]);
  expect((await run(["auth", "status"], { ...BOTH, ACME_SERVER: "local" })).data).toEqual({
    signedIn: false,
    server: ORIGINS.local,
    serverName: "local",
  });
});

test("help and --schema list every Token Variable as optional, each described with its Server's name, whatever the environment picks", async () => {
  const { run } = await setUp();
  const environments: readonly Readonly<Record<string, string>>[] = [{}, { ACME_SERVER: "local" }];
  for (const env of environments) {
    const schema = (await run(["me", "--schema"], env)).data;
    expect(schema).toMatchObject({
      env: {
        properties: {
          [DEV_TOKEN]: {
            type: "string",
            description:
              "A token to send to dev instead of signing in, such as a personal access token",
          },
          [PROD_TOKEN]: {
            type: "string",
            description:
              "A token to send to prod instead of signing in, such as a personal access token",
          },
        },
        required: [],
      },
    });
    const help = await acme.run(["me", "--help"], { env, isTTY: true });
    expect(help.stdout).toContain(DEV_TOKEN);
    expect(help.stdout).toContain("A token to send to prod instead of signing in");
  }
});

test("status names the Token Variable its token comes from, for the Server picked", async () => {
  const { run } = await setUp();
  expect((await run(["auth", "status"], { ...BOTH, ACME_SERVER: "prod" })).data).toEqual({
    signedIn: true,
    server: ORIGINS.prod,
    serverName: "prod",
    source: "env",
    variable: PROD_TOKEN,
  });
});

test("a token the API rejects fails AUTH_REQUIRED naming the picked Token Variable only", async () => {
  const { run } = await setUp();
  const r = await run(["me"], { [DEV_TOKEN]: "bad", [PROD_TOKEN]: "prod-pat" });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.message).toBe(
    `The API rejected the token in ${DEV_TOKEN}, used for ${ORIGINS.dev}.`,
  );
  expect(r.error?.hint).not.toContain(PROD_TOKEN);
});

test("a Token Variable set only in the env file is ignored when the environment sets a Server Variable the env file does not, and the hint says why", async () => {
  const { home, sent, run } = await setUp();
  const envFile = join(home, "env");
  await writeFile(envFile, `${DEV_TOKEN}=dev-pat\n`);
  expect((await run(["me"], {}, envFile)).data).toEqual({ ok: true });
  const r = await run(["me"], { ACME_SERVER: "dev" }, envFile);
  expect(r.error?.code).toBe("AUTH_REQUIRED");
  expect(r.error?.hint).toContain(
    `${DEV_TOKEN} in ${envFile} was ignored because ACME_SERVER is set in the environment`,
  );
  expect(sent).toEqual(["Bearer dev-pat"]);
});

const ServerEnv = z.object({ ACME_SERVER: z.string().default("prod").describe("The Server") });
const prodGrant = () =>
  deviceGrant({
    clientId: "acme-cli",
    metadata: {
      tokenEndpoint: `${ORIGINS.prod}/token`,
      deviceAuthorizationEndpoint: `${ORIGINS.prod}/device`,
    },
  });

test("oauth() refuses tokenEnv.variables that names no Token Variable", () => {
  expect(() =>
    oauth({ env: ServerEnv, grant: prodGrant, tokenEnv: { variables: {}, pick: () => undefined } }),
  ).toThrow("oauth: tokenEnv.variables names no Token Variable");
});

const bothVariables = {
  variables: { [DEV_TOKEN]: "dev", [PROD_TOKEN]: "prod" },
  pick: (): typeof PROD_TOKEN => PROD_TOKEN,
};
const DeclaresProdToken = z.object({ [PROD_TOKEN]: z.string().optional() });

test.each([
  ["env", () => oauth({ env: DeclaresProdToken, grant: prodGrant, tokenEnv: bothVariables })],
  [
    "grantEnv",
    () =>
      oauth({
        env: ServerEnv,
        grantEnv: DeclaresProdToken,
        grant: prodGrant,
        tokenEnv: bothVariables,
      }),
  ],
])("oauth() refuses a %s that declares one of tokenEnv.variables", (option, create) => {
  expect(create).toThrow(`oauth: ${option} declares ${PROD_TOKEN}`);
});

const cliPicking = (
  pick: () => string | undefined,
  variables: Readonly<Record<string, string>>,
) => {
  const { status } = oauth({
    env: ServerEnv,
    grant: prodGrant,
    tokenEnv: { variables, pick },
    tokenStore: "file",
  });
  return createCli({ name: "acme", version: "1.0.0", commands: { status } });
};

test("a pick that returns a name tokenEnv.variables does not hold fails the call as INTERNAL", async () => {
  const r = await cliPicking(() => "ACME_TYPO", { [PROD_TOKEN]: "prod" }).run(["status"], {
    env: { XDG_CONFIG_HOME: await scratch(), ACME_TYPO: "pat" },
  });
  expect([r.exitCode, r.error?.code]).toEqual([1, "INTERNAL"]);
});

test("createCli checks each Token Variable's name as it checks any declared variable", () => {
  expect(() => cliPicking(() => undefined, { "acme-token": "prod" })).toThrow(
    'Env variable "acme-token" is not UPPER_SNAKE_CASE.',
  );
});

test("pick may return only a name tokenEnv.variables holds", () => {
  oauth({
    env: ServerEnv,
    grant: prodGrant,
    tokenEnv: {
      variables: { [PROD_TOKEN]: "prod" },
      // @ts-expect-error ACME_TYPO is not among tokenEnv.variables
      pick: () => "ACME_TYPO",
    },
  });
});

test("a Server pick gives no Token Variable sends its stored token, with every Token Variable set", async () => {
  const { home, sent, run } = await setUp();
  await storeTokens(
    home,
    {
      accessToken: "stored-local",
      id: "set-1",
      afterRejection: false,
      server: ORIGINS.local,
      data: { tokenEndpoint: `${ORIGINS.local}/token` },
    },
    "http_127.0.0.1_8080",
  );
  expect((await run(["me"], { ...BOTH, ACME_SERVER: "local" })).data).toEqual({ ok: true });
  expect(sent).toEqual(["Bearer stored-local"]);
});

const withAccounts = acmeAuth(true);
const acmeAccounts = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login: withAccounts.login }, me: meCommand(withAccounts.auth) },
});

test("--account with the picked Token Variable set fails ACCOUNT_WITH_TOKEN naming that variable only", async () => {
  const r = await acmeAccounts.run(["me", "--account", "alice"], {
    env: { XDG_CONFIG_HOME: await scratch(), ...BOTH, ACME_SERVER: "prod" },
  });
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_WITH_TOKEN"]);
  expect(r.error?.message).toContain(PROD_TOKEN);
  expect(`${r.error?.message} ${r.error?.hint}`).not.toContain(DEV_TOKEN);
});

test("signed out with --account, AUTH_REQUIRED's hint runs login and does not offer the Token Variable, which --account refuses", async () => {
  const r = await acmeAccounts.run(["me", "--account", "alice"], {
    env: { XDG_CONFIG_HOME: await scratch() },
  });
  expect([r.exitCode, r.error?.code, r.error?.hint]).toEqual([
    5,
    "AUTH_REQUIRED",
    "Run: acme auth login",
  ]);
});
