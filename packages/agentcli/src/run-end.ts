import type { Clock } from "./clock.ts";
import { type Grace, LATE } from "./deadline.ts";
import type { CtxFetch } from "./fetch.ts";

/** How a run ended, as its exit code and Error Line tell it. */
export type RunEndOutcome =
  | { readonly kind: "ok" }
  | {
      readonly kind: "error";
      readonly code: string;
      readonly exitCode: number;
      readonly message: string;
    };

/** What `onRunEnd` learns of a run: never its args, input, stdout or data. */
export interface RunEnd {
  readonly command: readonly string[] | null;
  readonly outcome: RunEndOutcome;
  readonly cliVersion: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly dryRun: boolean;
}

export interface RunEndContext {
  readonly fetch: CtxFetch;
  readonly clock: Clock;
  readonly configDir: string;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
}

export type OnRunEnd = (run: RunEnd, ctx: RunEndContext) => void | Promise<void>;

/** What the run hands `reportRunEnd`: the hook's clock, folder and log, a fetch bound to a signal, what measures its duration, and its grace. */
export interface RunEndHost {
  readonly startedWait: number;
  readonly clock: Clock;
  readonly configDir: () => Promise<() => string>;
  readonly log: (message: string) => void;
  readonly fetchUnder: (signal: AbortSignal, log: (message: string) => void) => CtxFetch;
  readonly measure: Clock;
  readonly grace: Grace;
}

const UNDESCRIBED = "a value that cannot be described";

function describeThrown(error: unknown): string {
  try {
    const text: unknown = error instanceof Error ? error.message : String(error);
    return typeof text === "string" ? text : UNDESCRIBED;
    // oxlint-disable-next-line eslint/preserve-caught-error -- describing the thrown value threw, and that second error says nothing about the hook
  } catch {
    return UNDESCRIBED;
  }
}

const frozenRun = (run: RunEnd): RunEnd =>
  Object.freeze({
    ...run,
    command: run.command === null ? null : Object.freeze([...run.command]),
    outcome: Object.freeze({ ...run.outcome }),
  });

const settledQuietly = (promise: Promise<unknown>): void => {
  promise.then(
    (): undefined => undefined,
    (): undefined => undefined,
  );
};

/** Calls the hook within its budget, logs its failure or overrun, never throws, and cancels what it left running once it ends. */
export async function reportRunEnd(
  hook: OnRunEnd,
  run: Omit<RunEnd, "durationMs">,
  host: RunEndHost,
): Promise<void> {
  const { grace } = host;
  if (grace.ms <= 0) {
    host.log("onRunEnd was not called: the shutdown grace had run out.");
    return;
  }
  let open = true;
  const log = (message: string) => {
    if (open) host.log(message);
  };
  const failed = (error: unknown) => log(`onRunEnd failed: ${describeThrown(error)}`);
  const overran = () => log(`onRunEnd did not end within ${grace.ms} ms; moving on.`);
  const deadline = new AbortController();
  const { signal } = deadline;
  const send = host.fetchUnder(signal, log);
  let running = 0;
  const fetch: CtxFetch = (input, init) => {
    running += 1;
    const request = send(input, init).finally(() => {
      running -= 1;
    });
    settledQuietly(request);
    return request;
  };
  let ended: "done" | typeof LATE | "failed" = "failed";
  let start: number | undefined;
  try {
    const findConfigDir = await host.configDir();
    const ctx: RunEndContext = {
      fetch,
      clock: { now: host.clock.now.bind(host.clock), sleep: host.clock.sleep.bind(host.clock) },
      get configDir() {
        return findConfigDir();
      },
      signal,
      log,
    };
    start = host.measure.now();
    const result = hook(frozenRun({ ...run, durationMs: start - host.startedWait }), ctx);
    ended = await grace.within(Promise.resolve(result).then(() => "done" as const));
  } catch (error) {
    failed(error);
  }
  if (ended === LATE) deadline.abort();
  if (start !== undefined && (ended === LATE || host.measure.now() - start > grace.ms)) {
    overran();
  }
  const left = running > 0;
  deadline.abort();
  if (ended === "done" && left) {
    log("onRunEnd returned with requests still running; they were cancelled.");
  }
  open = false;
}
