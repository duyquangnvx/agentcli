import type { CtxFetch } from "./fetch.ts";
import type { Clock } from "./job.ts";

export const RUN_END_GRACE_MS = 2000;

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

/** What the run hands `reportRunEnd`: the hook's clock, folder and log, a fetch bound to a signal, what times the hook, and how long it may take. */
export interface RunEndHost {
  readonly clock: Clock;
  readonly configDir: string;
  readonly log: (message: string) => void;
  readonly fetchUnder: (signal: AbortSignal) => CtxFetch;
  readonly measure: Clock;
  readonly budgetMs: number;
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

type Handler = (event: Event) => void;
type Listener = Handler | { handleEvent(event: Event): void };
type ListenerOptions = Parameters<AbortSignal["addEventListener"]>[2];

// Node reports a throw from an abort listener as an uncaught exception, which ends the process, so each listener the hook adds runs under a catch.
function guarded(signal: AbortSignal, onError: (error: unknown) => void): AbortSignal {
  const wrapped = new WeakMap<Listener, Handler>();
  const wrap = (listener: Listener): Handler => {
    const known = wrapped.get(listener);
    if (known) return known;
    const safe: Handler = (event) => {
      try {
        if (typeof listener === "function") listener.call(signal, event);
        else listener.handleEvent(event);
      } catch (error) {
        onError(error);
      }
    };
    wrapped.set(listener, safe);
    return safe;
  };
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  let handler: AbortSignal["onabort"] = null;
  return Object.defineProperties(signal, {
    addEventListener: {
      value: (type: string, listener: Listener | null, options?: ListenerOptions) => {
        if (listener) add(type, wrap(listener), options);
      },
    },
    removeEventListener: {
      value: (type: string, listener: Listener | null, options?: ListenerOptions) => {
        if (listener) remove(type, wrapped.get(listener) ?? listener, options);
      },
    },
    onabort: {
      get: () => handler,
      set: (next: AbortSignal["onabort"]) => {
        if (handler) remove("abort", wrap(handler));
        handler = next;
        if (next) add("abort", wrap(next));
      },
    },
  });
}

const settledQuietly = (promise: Promise<unknown>): void => {
  promise.then(
    (): undefined => undefined,
    (): undefined => undefined,
  );
};

/** Calls the hook within its budget, logs its failure or overrun, never throws, and cancels what it left running once it ends. */
export async function reportRunEnd(hook: OnRunEnd, run: RunEnd, host: RunEndHost): Promise<void> {
  const { budgetMs } = host;
  if (budgetMs <= 0) {
    host.log("onRunEnd was not called: the shutdown grace had run out.");
    return;
  }
  let open = true;
  const log = (message: string) => {
    if (open) host.log(message);
  };
  const failed = (error: unknown) => log(`onRunEnd failed: ${describeThrown(error)}`);
  const overran = () => log(`onRunEnd did not end within ${budgetMs} ms; moving on.`);
  const deadline = new AbortController();
  const signal = guarded(deadline.signal, failed);
  const send = host.fetchUnder(signal);
  let running = 0;
  const fetch: CtxFetch = (input, init) => {
    running += 1;
    const request = send(input, init).finally(() => {
      running -= 1;
    });
    settledQuietly(request);
    return request;
  };
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => {
      deadline.abort();
      resolve("expired");
    }, budgetMs);
  });
  const start = host.measure.now();
  let returned = false;
  try {
    const result = hook(frozenRun(run), {
      fetch,
      clock: host.clock,
      configDir: host.configDir,
      signal,
      log,
    });
    if (host.measure.now() - start > budgetMs) {
      settledQuietly(Promise.resolve(result));
      overran();
      return;
    }
    const ended = await Promise.race([
      Promise.resolve(result).then(() => "done" as const),
      expired,
    ]);
    if (ended === "expired") overran();
    else returned = true;
  } catch (error) {
    failed(error);
  } finally {
    clearTimeout(timer);
    const left = running > 0;
    deadline.abort();
    if (returned && left)
      log("onRunEnd returned with requests still running; they were cancelled.");
    open = false;
  }
}
