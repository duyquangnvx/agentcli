import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { tempDir } from "../../../../scripts/temp-dir.ts";
import { type Auth, oauth, deviceGrant } from "../../src/auth/index.ts";
import { originServer } from "../../src/auth/server.ts";
import { LOCK_POLL_MS, LOCK_WAIT_MS } from "../../src/auth/store-lock.ts";
import { storePlace } from "../../src/auth/store-place.ts";
import { openStore } from "../../src/auth/store.ts";
import {
  type Cli,
  CliError,
  type Clock,
  type CtxFetch,
  createCli,
  defineCommand,
} from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";
import { memoryCredentials } from "./memory-credentials.ts";
import { API_URL } from "./provider.ts";

export const TOKEN_ENV = "ACME_TOKEN";
export const CLI_NAME = "acme";
export const EPOCH_MS = 1_800_000_000_000;

export const scratch = (): Promise<string> => tempDir("agentcli-auth-");

export const SERVER_ENV = "ACME_SERVER";
export const PROD = "https://id.example.com";

/** The endpoints a Token Set signed in at `PROD` records as its `data`; `storeTokens` adds them to a set without any. */
export const PROD_ENDPOINTS = {
  tokenEndpoint: `${PROD}/token`,
  revocationEndpoint: `${PROD}/revoke`,
};

/** A pending flow's `device.json` at `PROD`, as a past login left it. */
export const deviceFile = (flow: {
  readonly id?: string;
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: number;
  readonly interval: number;
  readonly verificationUriComplete?: string;
  readonly data?: object;
}) => {
  const { deviceCode, id = deviceCode, data = PROD_ENDPOINTS, ...rest } = flow;
  return { server: PROD, id, ...rest, data: { deviceCode, ...data } };
};

/** The scratch config home's store folder for the fixture CLI and one server, `PROD` by default. */
export const authDir = (configHome: string, server = "https_id.example.com"): string =>
  join(configHome, CLI_NAME, "auth", server);

/** Writes `contents` as the fixture CLI's `tokens.json` for `server`'s folder under `configHome`, as a past sign-in left it, recorded for `PROD` with `PROD_ENDPOINTS` as its data unless it gives its own. */
export const storeTokens = async (
  configHome: string,
  contents: unknown,
  server?: string,
): Promise<string> => {
  await mkdir(authDir(configHome, server), { recursive: true });
  const path = join(authDir(configHome, server), "tokens.json");
  const signedInAtProd =
    typeof contents === "object" && contents !== null
      ? { server: PROD, data: PROD_ENDPOINTS, ...contents }
      : contents;
  await writeFile(
    path,
    typeof signedInAtProd === "string" ? signedInAtProd : JSON.stringify(signedInAtProd),
  );
  return path;
};

/** A clock whose sleeps pass at once, recording each. */
export function fakeClock(start = EPOCH_MS) {
  let now = start;
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
  return { clock, sleeps, pass: (ms: number) => (now += ms) };
}

const YIELD_MS = 1;

/**
 * A fake clock of a call's own from `start` whose lock waits pass no time while a lock stands in `dir`, so a call waiting for another's lock fails busy only on fake time, never because the holder's real file work is slow.
 * `onLockWait` runs as each lock wait starts.
 */
export function lockWaitClock(
  dir: string,
  start: number,
  onLockWait: () => void = () => undefined,
): Clock {
  const own = fakeClock(start).clock;
  return {
    now: own.now,
    sleep: async (ms, signal) => {
      if (ms !== LOCK_POLL_MS) return own.sleep(ms, signal);
      onLockWait();
      if (existsSync(join(dir, "lock.json"))) return await delay(YIELD_MS);
      return own.sleep(ms, signal);
    },
  };
}

/** A fake clock from `start` whose lock waits jump to their deadline, so a call waiting on a lock that stays held fails busy in about two rounds instead of polling through `LOCK_WAIT_MS`. */
export function lockDeadlineClock(start = EPOCH_MS) {
  const time = fakeClock(start);
  const clock: Clock = {
    now: time.clock.now,
    sleep: (ms, signal) => time.clock.sleep(ms === LOCK_POLL_MS ? LOCK_WAIT_MS : ms, signal),
  };
  return { ...time, clock };
}

/** A fetch that records every request and answers none. */
export function noServer() {
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    requests.push(urlOf(input));
    throw new TypeError("fetch failed", { cause: new Error("no server in this test") });
  };
  return { fetch, requests };
}

const endpointsAt = (origin: string) => ({
  tokenEndpoint: `${origin}/token`,
  deviceAuthorizationEndpoint: `${origin}/device`,
  revocationEndpoint: `${origin}/revoke`,
});

const prodGrant = deviceGrant({ clientId: "acme-cli", metadata: endpointsAt(PROD) });

/** The server at `PROD` that signs in with `deviceGrant`, keeping its store under the config folder `configFolder` and refresh tokens in files. */
export const prodServer = (configFolder: string) => {
  const url = originServer("fixture", PROD);
  return {
    url,
    grant: prodGrant,
    store: storePlace(
      () => configFolder,
      url,
      prodGrant,
      { kind: "file", credentials: memoryCredentials().store, service: `agentcli:${CLI_NAME}` },
      false,
    ),
  };
};

/** The store, under the config folder `configFolder`, of a server at `PROD` that signs in with `deviceGrant`, keeping refresh tokens in files, opened for a call on `clock` that cancels on `signal`. */
export const prodStore = (
  configFolder: string,
  { clock = fakeClock().clock, signal = new AbortController().signal } = {},
) =>
  openStore(prodServer(configFolder).store, {
    clock,
    signal,
    log: () => undefined,
    errors: {
      command: "auth",
      fail: (code, message, options) => new CliError(code, message, options),
      logoutLine: () => `${CLI_NAME} auth logout`,
    },
  });

const { login, logout, status, auth } = oauth({
  env: z.object({
    [SERVER_ENV]: z.string().default(PROD).describe("The sign-in server's origin"),
  }),
  grant: (env) =>
    deviceGrant({
      clientId: "acme-cli",
      scope: "read write",
      metadata: endpointsAt(env[SERVER_ENV]),
    }),
  tokenEnv: TOKEN_ENV,
  tokenStore: "file",
});

export const MS_PER_S = 1000;
const waitS = z.number().default(0).describe("Fake-clock seconds to wait first");

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const wait = async (seconds: number, ctx: { clock: Clock; signal: AbortSignal }) => {
  if (seconds > 0) await ctx.clock.sleep(seconds * MS_PER_S, ctx.signal);
};

const token = defineCommand({
  summary: "Return the token the command would send.",
  input: z.object({
    reject: z.boolean().default(false).describe("Act as if the API answered 401"),
    rejectToken: z.string().optional().describe("The token to say the API rejected"),
    waitS,
  }),
  uses: { auth },
  run: async ({ reject, rejectToken, waitS }, ctx) => {
    await wait(waitS, ctx);
    if (reject) throw await ctx.auth.rejected(rejectToken ?? (await ctx.auth.token()));
    return { token: await ctx.auth.token() };
  },
});

const UNAUTHORIZED = 401;

/** Sends one request to the fake API as an Author would: the token from `token()`, and `rejected(token)` on a 401. */
const send = async (ctx: { auth: Auth; fetch: CtxFetch }, method = "GET"): Promise<boolean> => {
  const sent = await ctx.auth.token();
  const response = await ctx.fetch(API_URL, { method, headers: bearer(sent) });
  if (response.status === UNAUTHORIZED) throw await ctx.auth.rejected(sent);
  return response.ok;
};

const api = defineCommand({
  summary: "Read from the fake API with the Operator's token.",
  input: z.object({ waitS }),
  output: z.object({ ok: z.boolean() }),
  uses: { auth },
  requires: [auth.requiring({ scope: ["read"] })],
  run: async ({ waitS }, ctx) => {
    await wait(waitS, ctx);
    return { ok: await send(ctx) };
  },
});

const twice = defineCommand({
  summary: "Send two requests at once with one token.",
  description:
    "Send two requests at once with one token, and say what rejected() gave for each 401.",
  input: z.object({}),
  output: z.object({ codes: z.array(z.string()) }),
  uses: { auth },
  run: async (_input, ctx) => {
    const sent = await ctx.auth.token();
    const responses = await Promise.all(
      [0, 1].map(() => ctx.fetch(API_URL, { headers: bearer(sent) })),
    );
    const codes: string[] = [];
    for (const response of responses) {
      if (response.status === UNAUTHORIZED) codes.push((await ctx.auth.rejected(sent)).code);
    }
    return { codes };
  },
});

const update = defineCommand({
  summary: "Write to the fake API with the Operator's token; plan reads it first.",
  input: z.object({
    planWaitS: z.number().default(0).describe("Fake-clock seconds plan waits first"),
    waitS,
    postInPlan: z.boolean().default(false).describe("Have plan send a POST, which it may not"),
  }),
  output: z.object({ ok: z.boolean() }),
  effect: "write",
  uses: { auth },
  plan: async ({ planWaitS, waitS, postInPlan }, ctx) => {
    await wait(planWaitS, ctx);
    await send(ctx, postInPlan ? "POST" : "GET");
    return { waitS };
  },
  apply: async ({ waitS }, ctx) => {
    await wait(waitS, ctx);
    return { ok: await send(ctx, "POST") };
  },
});

/** Each time `change`'s plan ran, so a test sees whether a failure came before it. */
export const plans: number[] = [];

const change = defineCommand({
  summary: "Change something with the Operator's token.",
  input: z.object({}),
  output: z.object({ planned: z.boolean() }),
  effect: "write",
  uses: { auth },
  plan: () => {
    plans.push(plans.length);
    return { planned: true };
  },
  apply: (planned) => planned,
});

const erase = defineCommand({
  summary: "Erase something with the Operator's token.",
  input: z.object({ id: z.string().describe("The thing to erase") }),
  output: z.object({ erased: z.boolean() }),
  effect: "destructive",
  target: "id",
  uses: { auth },
  plan: () => ({ erased: true }),
  apply: (planned) => planned,
});

export const cli: Cli = createCli({
  name: CLI_NAME,
  version: "1.0.0",
  commands: { auth: { login, logout, status }, token, api, twice, update, change, erase },
});
