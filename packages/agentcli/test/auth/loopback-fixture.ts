import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { type Account, oauth, loopbackGrant } from "../../src/auth/index.ts";
import { type Cli, createCli } from "../../src/index.ts";
import { inProcessLoopback } from "../../src/testkit/in-process-loopback.ts";
import {
  AUTHORIZATION_ENDPOINT,
  CLIENT_ID,
  CLIENT_SECRET,
  CODE_REVOCATION_ENDPOINT,
  CODE_TOKEN_ENDPOINT,
  fakeCodeProvider,
} from "./code-provider.ts";
import { fakeClock, scratch, TOKEN_ENV } from "./fixture.ts";

export const LOGIN = ["auth", "login"];

const LOOPBACK_SERVER_FOLDER = "https_id.example.com";

const grant = () =>
  loopbackGrant({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    scope: "openid youtube",
    metadata: {
      authorizationEndpoint: AUTHORIZATION_ENDPOINT,
      tokenEndpoint: CODE_TOKEN_ENDPOINT,
      revocationEndpoint: CODE_REVOCATION_ENDPOINT,
    },
    authorizationParameters: { access_type: "offline", prompt: "consent" },
  });

const plain = oauth({ env: z.object({}), grant, tokenEnv: TOKEN_ENV, tokenStore: "file" });

/** Who each access token signs in as, which the accounts CLI's `identify` reads. */
export const loopbackIdentities = new Map<string, Account>();

const accounts = oauth({
  env: z.object({}),
  grant,
  tokenEnv: TOKEN_ENV,
  tokenStore: "file",
  identify: async (token, ctx) => {
    const account = loopbackIdentities.get(token);
    if (account === undefined) throw ctx.invalid({ error: "unknown_token" });
    return account;
  },
});

export const loopbackCli: Cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login: plain.login, logout: plain.logout, status: plain.status } },
});

export const loopbackAccountsCli: Cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    auth: { login: accounts.login, logout: accounts.logout, status: accounts.status },
  },
});

interface BrowserAnswer {
  readonly status: number;
  readonly text: string;
}

/**
 * A scratch store, a fake clock for the calls, a fake provider, and the testkit's in-process listeners on that clock.
 * `launchDelayMs` holds back the listener's report from the call that launched it. `stop` cancels every listener still running; `listeners` holds their results.
 */
export const setUpLoopback = async (
  cli: Cli = loopbackCli,
  { openFails = false, launchDelayMs = 0 } = {},
) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeCodeProvider();
  const env = { XDG_CONFIG_HOME: home };
  const opened: string[] = [];
  const loopback = inProcessLoopback(cli, {
    login: LOGIN,
    env,
    fetch: provider.fetch,
    clock: time.clock,
    reportDelayMs: launchDelayMs,
    openBrowser: async (url) => {
      if (openFails) throw new Error("no browser here");
      opened.push(url);
    },
  });
  const run = (argv: readonly string[] = LOGIN, extra: { isTTY?: boolean } = {}) =>
    cli.run(argv, {
      env,
      fetch: provider.fetch,
      clock: time.clock,
      resources: [loopback.caller],
      ...extra,
    });
  const browse = async (redirect: string): Promise<BrowserAnswer> => {
    const response = await fetch(redirect);
    return { status: response.status, text: await response.text() };
  };
  const storeDir = join(home, "acme", "auth", LOOPBACK_SERVER_FOLDER);
  const fileOf = async (path: string): Promise<unknown> =>
    JSON.parse(await readFile(join(storeDir, path), "utf8"));
  return {
    home,
    time,
    provider,
    run,
    browse,
    listeners: loopback.listeners,
    opened,
    storeDir,
    fileOf,
    stop: loopback.stopListeners,
  };
};
