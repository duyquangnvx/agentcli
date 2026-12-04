import type { Cli, Clock, Replacement, RunOptions, RunResult } from "../index.ts";
import {
  LISTENER_VARIABLE,
  type Listening,
  type LoopbackHost,
  replacingHost,
} from "../internal/loopback-host.ts";
import { sleep } from "../internal/sleep.ts";

export interface InProcessLoopbackOptions {
  readonly login: readonly string[];
  readonly env: NonNullable<RunOptions["env"]>;
  readonly fetch: typeof fetch;
  readonly clock: Clock;
  readonly openBrowser?: LoopbackHost["openBrowser"];
  readonly reportDelayMs?: number;
}

/**
 * Listeners run in-process in place of the spawned one: `caller` goes in the `resources` of a `login` call, whose launch runs `login` again as the listener on the same `env` and `fetch`, reading `now` from `clock` but sleeping for real.
 * `listeners` holds each listener's call as it starts; `stopListeners` cancels every one, waits for it to end, and rejects with what a listener's call rejected with.
 */
export interface InProcessLoopback {
  readonly caller: Replacement;
  readonly listeners: readonly Promise<RunResult>[];
  stopListeners(): Promise<void>;
}

const openNoBrowser = async (): Promise<void> => undefined;

export function inProcessLoopback(cli: Cli, options: InProcessLoopbackOptions): InProcessLoopback {
  const {
    login,
    env,
    fetch: send,
    clock,
    openBrowser = openNoBrowser,
    reportDelayMs = 0,
  } = options;
  const listenerClock: Clock = { now: () => clock.now(), sleep };
  const stoppers: AbortController[] = [];
  const listeners: Promise<RunResult>[] = [];

  const launch = (flowId: string): Promise<Listening> =>
    new Promise((resolve, reject) => {
      const stopping = new AbortController();
      let reported = false;
      const listenerHost: LoopbackHost = {
        launch: () => Promise.reject(new Error("A listener launches no listener of its own.")),
        report: (listening) => {
          reported = true;
          setTimeout(() => resolve(listening), reportDelayMs);
        },
        openBrowser,
      };
      const run = cli.run(login, {
        env: { ...env, [LISTENER_VARIABLE]: flowId },
        fetch: send,
        clock: listenerClock,
        signal: stopping.signal,
        resources: [replacingHost(listenerHost)],
      });
      stoppers.push(stopping);
      listeners.push(run);
      run.then((result) => {
        if (!reported) reject(new Error(`The listener ended before it listened: ${result.stderr}`));
      }, reject);
    });

  const callerHost: LoopbackHost = {
    launch,
    report: () => {
      throw new Error("Only a listener reports where to sign in.");
    },
    openBrowser,
  };

  const stopListeners = async (): Promise<void> => {
    for (const stopping of stoppers) stopping.abort("SIGTERM");
    const ended = await Promise.allSettled(listeners);
    const failures: unknown[] = ended.flatMap((each): unknown[] =>
      each.status === "rejected" ? [each.reason] : [],
    );
    if (failures.length > 0) {
      throw new AggregateError(failures, "A listener's cli.run rejected instead of resolving.");
    }
  };

  return { caller: replacingHost(callerHost), listeners, stopListeners };
}
