import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { type Account, oauth, deviceGrant } from "../../src/auth/index.ts";
import { type Cli, createCli, defineCommand } from "../../src/index.ts";
import { authDir, fakeClock, PROD, SERVER_ENV, scratch, TOKEN_ENV } from "./fixture.ts";
import { API_URL, accessTokenOf, fakeProvider, type ProviderOptions } from "./provider.ts";

/** Who each access token signs in as, which `identify` reads; a token missing here fails it as the provider's answer it cannot use. */
export const identities = new Map<string, Account>();

/** The tokens `identify` was given, in order. */
export const identified: string[] = [];

export const acmeAuth = oauth({
  env: z.object({
    [SERVER_ENV]: z.string().default(PROD).describe("The sign-in server's origin"),
  }),
  grant: (env) =>
    deviceGrant({
      clientId: "acme-cli",
      metadata: {
        tokenEndpoint: `${env[SERVER_ENV]}/token`,
        deviceAuthorizationEndpoint: `${env[SERVER_ENV]}/device`,
        revocationEndpoint: `${env[SERVER_ENV]}/revoke`,
      },
    }),
  tokenEnv: TOKEN_ENV,
  tokenStore: "file",
  identify: async (token, ctx) => {
    identified.push(token);
    const account = identities.get(token);
    if (account === undefined) throw ctx.invalid({ error: "unknown_token" });
    return account;
  },
});

const { login, logout, status, auth } = acmeAuth;

const UNAUTHORIZED = 401;

const read = defineCommand({
  description: "Read from the fake API as an Account.",
  input: z.object({}),
  output: z.object({ token: z.string(), account: z.string().optional() }),
  uses: { auth },
  run: async (_input, ctx) => {
    const token = await ctx.auth.token();
    const response = await ctx.fetch(API_URL, { headers: { authorization: `Bearer ${token}` } });
    if (response.status === UNAUTHORIZED) throw await ctx.auth.rejected(token);
    return { token, ...(ctx.auth.account ? { account: ctx.auth.account.key } : {}) };
  },
});

export const write = defineCommand({
  description: "Change something as an Account.",
  input: z.object({}),
  output: z.object({ account: z.string().optional() }),
  effect: "write",
  uses: { auth },
  plan: (_input, ctx) => ({ account: ctx.auth.account?.key }),
  apply: (planned) => planned,
});

const remove = defineCommand({
  description: "Remove a video of an Account.",
  input: z.object({ video: z.string().describe("The video to remove") }),
  output: z.object({ account: z.string().optional(), removed: z.string() }),
  effect: "destructive",
  target: "video",
  uses: { auth },
  plan: ({ video }, ctx) => ({ account: ctx.auth.account?.key, removed: video }),
  apply: (planned) => planned,
});

const upload = defineCommand({
  description: "Upload a video as an Account.",
  input: z.object({}),
  uses: { auth },
  requires: [auth.requiring({ scope: ["upload"] })],
  run: (_input, ctx) => ({ account: ctx.auth.account?.key }),
});

export const accountsCli: Cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status }, read, write, remove, upload },
});

export const ALICE: Account = { key: "UCalice", label: "Alice's Channel" };
export const BOB: Account = { key: "UCbob", label: "Bob's Channel" };

/** The folder of `key` in the server's folder: ADR 0023's rule, with `.` encoded too. */
export const ALICE_FOLDER = "%55%43alice";
export const BOB_FOLDER = "%55%43bob";

/** A scratch store, a fake clock and a fake provider on that clock, with `run` calling the accounts CLI there. */
export const setUpAccounts = async (options: ProviderOptions = {}) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock, options);
  const run = (argv: readonly string[], env: Record<string, string> = {}, envFile?: string) =>
    accountsCli.run(argv, {
      env: { XDG_CONFIG_HOME: home, ...env },
      ...(envFile === undefined ? {} : { envFile }),
      fetch: provider.fetch,
      clock: time.clock,
    });
  const signIn = async (account: Account) => {
    const started = await run(["auth", "login"]);
    const n = provider.deviceRequests().length;
    identities.set(accessTokenOf(n), account);
    provider.approve(n);
    const done = await run(["auth", "login"]);
    return { started, done };
  };
  const tokensOf = async (folder: string): Promise<unknown> =>
    JSON.parse(await readFile(join(authDir(home), folder, "tokens.json"), "utf8"));
  const entries = async (): Promise<string[]> =>
    (await readdir(authDir(home), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
  return { home, time, provider, run, signIn, tokensOf, entries };
};
