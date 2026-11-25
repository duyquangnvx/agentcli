import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect } from "vitest";

import type { Clock } from "../../src/index.ts";
import { urlOf } from "../fetch-input.ts";
import {
  authDir,
  cli,
  EPOCH_MS,
  fakeClock,
  PROD_ENDPOINTS,
  scratch,
  storeTokens,
} from "./fixture.ts";
import { API_URL, fakeProvider, type ProviderOptions, userCodeOf } from "./provider.ts";

export const HOUR_MS = 3_600_000;

/** A scratch store holding a Token Set that expires `expiresInMs` from the fake clock's start, and a fake provider on that clock. */
export const setUp = async (
  expiresInMs: number,
  options: ProviderOptions & { readonly refreshToken?: boolean } = {},
) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock, options);
  const stored = {
    accessToken: "secret-access-old",
    expiresAt: EPOCH_MS + expiresInMs,
    ...(options.refreshToken === false ? {} : { refreshToken: "secret-refresh-old" }),
    id: "set-1",
    afterRejection: false,
    endpoints: PROD_ENDPOINTS,
  };
  await storeTokens(home, stored);
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock: time.clock });
  const tokens = async (): Promise<unknown> =>
    JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"));
  return { home, time, provider, run, tokens, stored };
};

const LOCK_POLL_MS = 50;

/**
 * Runs `argv` twice at once, each call on a fake clock of its own from the shared one's time, so one call's instant waits cannot run out the other's lock wait.
 * The first refresh answer is held until a call waits on the lock, so the other has read the store before that refresh is stored.
 */
export const runTwice = async (
  { home, time, provider }: Awaited<ReturnType<typeof setUp>>,
  argv: readonly string[],
) => {
  let waiting: () => void = () => undefined;
  const aCallWaits = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const isRefresh = urlOf(input) !== API_URL && provider.refreshes().length === 0;
    const response = await provider.fetch(input, init);
    if (isRefresh) await aCallWaits;
    return response;
  };
  const clockOfItsOwn = (): Clock => {
    const own = fakeClock(time.clock.now()).clock;
    return {
      now: own.now,
      sleep: async (ms, signal) => {
        if (ms === LOCK_POLL_MS) waiting();
        await own.sleep(ms, signal);
      },
    };
  };
  return Promise.all(
    [0, 1].map(() =>
      cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch, clock: clockOfItsOwn() }),
    ),
  );
};

/** Asserts the call failed AUTH_REQUIRED, exit 5, with a hint running login, the set cleared, and that the next login starts a new flow. */
export const expectSignedOut = async (
  r: Awaited<ReturnType<typeof cli.run>>,
  { home, provider, run }: Awaited<ReturnType<typeof setUp>>,
) => {
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toContain("Run: acme auth login");
  expect(r.stdout + r.stderr).not.toContain("secret-");
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
  const login = await run(["auth", "login"]);
  expect(login.data).toMatchObject({ state: "pending", userCode: userCodeOf(1) });
  expect(provider.deviceRequests()).toHaveLength(1);
};
