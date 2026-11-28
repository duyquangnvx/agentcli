import { z } from "zod";

import {
  type Cli,
  type Clock,
  type Resource,
  type RunOptions,
  type RunResult,
  replace,
} from "../index.ts";
import {
  LISTENER_VARIABLE,
  LOOPBACK_HOST,
  type Listening,
  type LoopbackHost,
} from "../internal/loopback-host.ts";
import { sleep } from "../internal/sleep.ts";

/** What `signIn` runs `login` with; `redirect` plays the provider, answering the query it redirects back with for the authorization URL `login` returned. */
export interface SignInOptions {
  readonly env: NonNullable<RunOptions["env"]>;
  readonly fetch: typeof fetch;
  readonly clock?: Clock;
  readonly login?: readonly string[];
  readonly redirect: (authorizationUrl: URL) => URLSearchParams | Promise<URLSearchParams>;
}

const DEFAULT_LOGIN: readonly string[] = ["auth", "login"];

type Nothing = Readonly<Record<never, never>>;

const loopbackHost: Resource<LoopbackHost, Nothing, Nothing> = LOOPBACK_HOST;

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

interface Listener {
  readonly stopping: AbortController;
  readonly run: Promise<RunResult>;
}

/**
 * Signs in through a Loopback Grant's `login` in-process: runs `login` with `cli.run`, calls `redirect` with the authorization URL it returns, sends the redirect to the listener, and calls `login` again as `next`.
 * It returns the `RunResult` of the last call it made and never throws for a failed `login`, and stops every listener before it returns. It throws when `login` is not a Loopback Grant's.
 */
export async function signIn(cli: Cli, options: SignInOptions): Promise<RunResult> {
  const { env, fetch: send, clock, login = DEFAULT_LOGIN, redirect } = options;
  const listenerClock: Clock = { now: clock?.now ?? Date.now, sleep };
  const listeners: Listener[] = [];

  const quiet = async (): Promise<void> => undefined;

  const launch = (flowId: string): Promise<Listening> =>
    new Promise((resolve, reject) => {
      const stopping = new AbortController();
      const listenerHost: LoopbackHost = {
        launch: () => Promise.reject(new Error("A listener launches no listener of its own.")),
        report: resolve,
        openBrowser: quiet,
      };
      const run = cli.run(login, {
        env: { ...env, [LISTENER_VARIABLE]: flowId },
        fetch: send,
        clock: listenerClock,
        signal: stopping.signal,
        resources: [replace(loopbackHost, listenerHost)],
      });
      listeners.push({ stopping, run });
      run.then(
        (result) => reject(new Error(`The listener ended before it listened: ${result.stderr}`)),
        reject,
      );
    });

  const callerHost: LoopbackHost = {
    launch,
    report: () => {
      throw new Error("Only a listener reports where to sign in.");
    },
    openBrowser: quiet,
  };

  const call = (): Promise<RunResult> =>
    cli.run(login, {
      env,
      fetch: send,
      ...(clock === undefined ? {} : { clock }),
      resources: [replace(loopbackHost, callerHost)],
    });

  const stopped = async (): Promise<void> => {
    for (const { stopping } of listeners) stopping.abort("SIGTERM");
    await Promise.allSettled(listeners.map(({ run }) => run));
  };

  try {
    const started = await call();
    if (started.exitCode !== 0) return started;
    const pending = Pending.safeParse(started.data);
    if (!pending.success) {
      if (listeners.length === 0 && !SignedIn.safeParse(started.data).success) {
        throw notLoopback(login);
      }
      return started;
    }
    const authorizationUrl = new URL(pending.data.authorizationUrl);
    const target = redirectUriOf(authorizationUrl);
    target.search = (await redirect(authorizationUrl)).toString();
    const page = await globalThis.fetch(target);
    await page.text();
    await stopped();
    return await call();
  } finally {
    await stopped();
  }
}
