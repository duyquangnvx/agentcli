import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { type Account, oauth, deviceGrant } from "../../src/auth/index.ts";
import { credentialStore } from "../../src/auth/os-credentials.ts";
import { type Cli, createCli, defineCommand, replace } from "../../src/index.ts";
import { authDir, fakeClock, PROD, scratch, TOKEN_ENV } from "./fixture.ts";
import { memoryCredentials } from "./memory-credentials.ts";
import { API_URL, accessTokenOf, fakeProvider, type ProviderOptions } from "./provider.ts";

const grant = () =>
  deviceGrant({
    clientId: "acme-cli",
    metadata: {
      tokenEndpoint: `${PROD}/token`,
      deviceAuthorizationEndpoint: `${PROD}/device`,
      revocationEndpoint: `${PROD}/revoke`,
    },
  });

const identities = new Map<string, Account>();

const UNAUTHORIZED = 401;

const commandsOf = (signIn: ReturnType<typeof oauth>) => {
  const { login, logout, status, auth } = signIn;
  const api = defineCommand({
    description: "Read from the fake API with the Operator's token.",
    input: z.object({ reject: z.boolean().default(false).describe("Act as if the API said 401") }),
    output: z.object({ token: z.string() }),
    uses: { auth },
    run: async ({ reject }, ctx) => {
      const token = await ctx.auth.token();
      const response = await ctx.fetch(API_URL, { headers: { authorization: `Bearer ${token}` } });
      if (reject || response.status === UNAUTHORIZED) throw await ctx.auth.rejected(token);
      return { token };
    },
  });
  return { auth: { login, logout, status }, api };
};

const credentialsCli: Cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: commandsOf(oauth({ env: z.object({}), grant, tokenEnv: TOKEN_ENV })),
});

/** The fixture CLI that signs in as several Accounts, keeping refresh tokens in the credential store. */
export const accountsCredentialsCli: Cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: commandsOf(
    oauth({
      env: z.object({}),
      grant,
      tokenEnv: TOKEN_ENV,
      identify: async (token, ctx) => {
        const account = identities.get(token);
        if (account === undefined) throw ctx.invalid();
        return account;
      },
    }),
  ),
});

export const SERVICE = "agentcli:acme";
export const SERVER_ITEM = { service: SERVICE, account: "https_id.example.com" };

/** A scratch store, a fake clock and provider, and an in-memory credential store, with `run` calling `cli` there. */
export const setUpCredentials = async (
  cli: Cli = credentialsCli,
  options: ProviderOptions = {},
) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock, options);
  const credentials = memoryCredentials();
  const run = (argv: readonly string[], env: Record<string, string> = {}) =>
    cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, ...env },
      fetch: provider.fetch,
      clock: time.clock,
      resources: [replace(credentialStore, credentials.store)],
    });
  const signIn = async (account?: Account) => {
    await run(["auth", "login"]);
    const n = provider.deviceRequests().length;
    if (account !== undefined) identities.set(accessTokenOf(n), account);
    provider.approve(n);
    return run(["auth", "login"]);
  };
  const tokensIn = async (folder = ""): Promise<unknown> =>
    JSON.parse(await readFile(join(authDir(home), folder, "tokens.json"), "utf8"));
  return { home, time, provider, credentials, run, signIn, tokensIn };
};
