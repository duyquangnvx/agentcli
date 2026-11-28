import { z } from "zod";

import type { Cli, Clock, RunOptions, RunResult } from "../index.ts";
import { inProcessLoopback } from "./in-process-loopback.ts";

/** What `signIn` runs `login` with; `redirect` plays the provider, answering the query it redirects back with for the authorization URL `login` returned. */
export interface SignInOptions {
  readonly env: NonNullable<RunOptions["env"]>;
  readonly fetch: typeof fetch;
  readonly clock?: Clock;
  readonly login?: readonly string[];
  readonly redirect: (authorizationUrl: URL) => URLSearchParams | Promise<URLSearchParams>;
}

const DEFAULT_LOGIN: readonly string[] = ["auth", "login"];

const clockFromNow = (): Clock => {
  let now = Date.now();
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
};

const Pending = z.object({ state: z.literal("pending"), authorizationUrl: z.url() });

const SignedIn = z.object({ state: z.literal("signed-in") });

const notLoopback = (login: readonly string[]): Error =>
  new Error(
    `signIn ran ${JSON.stringify(login)}, which did not start a Loopback Grant's listener; signIn plays the browser only for a Loopback Grant's login. A Device Grant's login runs under cli.run as it is: approve on the fake provider, then call login again.`,
  );

const redirectUriOf = (authorizationUrl: URL): URL => {
  const redirectUri = authorizationUrl.searchParams.get("redirect_uri");
  if (redirectUri === null || !URL.canParse(redirectUri)) {
    throw new Error(
      `Expected login's authorizationUrl to carry a redirect_uri, but it has ${redirectUri ?? "none"}.`,
    );
  }
  return new URL(redirectUri);
};

const NOT_FOUND = 404;

const reachedListener = async (target: URL): Promise<void> => {
  const page = await globalThis.fetch(target);
  const text = await page.text();
  if (page.status === NOT_FOUND) {
    throw new Error(
      `Expected the listener to take the redirect to ${target.origin}${target.pathname}, but it answered ${page.status}, as for a request with no query: ${text}`,
    );
  }
};

/**
 * Signs in through a Loopback Grant's `login` in-process: runs `login` with `cli.run`, calls `redirect` with the authorization URL it returns, sends the redirect to the listener, and calls `login` again as `next`.
 * It returns the `RunResult` of the last call it made and never throws for a failed `login`, and stops every listener before it returns, the listener before `next` so its heartbeat cannot keep a flow alive that a wrong `state` left waiting. Without `clock`, the calls run on a fake clock from now whose sleeps return at once. It rejects when `login` is not a Loopback Grant's or the sign-in cannot be played: no `redirect_uri`, a 404 from the listener, or a listener's `cli.run` rejecting.
 */
export async function signIn(cli: Cli, options: SignInOptions): Promise<RunResult> {
  const { env, fetch: send, clock = clockFromNow(), login = DEFAULT_LOGIN, redirect } = options;
  const loopback = inProcessLoopback(cli, { login, env, fetch: send, clock });

  const call = (): Promise<RunResult> =>
    cli.run(login, {
      env,
      fetch: send,
      clock,
      resources: [loopback.caller],
    });

  try {
    const started = await call();
    if (started.exitCode !== 0) return started;
    const pending = Pending.safeParse(started.data);
    if (!pending.success) {
      if (loopback.listeners.length === 0 && !SignedIn.safeParse(started.data).success) {
        throw notLoopback(login);
      }
      return started;
    }
    const authorizationUrl = new URL(pending.data.authorizationUrl);
    const target = redirectUriOf(authorizationUrl);
    target.search = (await redirect(authorizationUrl)).toString();
    await reachedListener(target);
    await loopback.stopListeners();
    return await call();
  } finally {
    await loopback.stopListeners();
  }
}
