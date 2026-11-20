/** The wait a Job Command takes when `--wait` is not given, in seconds. */
export const DEFAULT_WAIT_S = 600;

/** The longest `--wait`, in seconds: a caller can only lower the wait. */
export const MAX_WAIT_S = 600;

/** The sleep after the first check; each later one doubles, up to `POLL_MAX_MS`. */
export const POLL_START_MS = 1000;

export const POLL_MAX_MS = 10_000;

const MS_PER_S = 1000;

/** Time as `ctx.clock` and a job's wait read it; `cli.run` takes a fake one so a long wait runs instantly in a test. */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** Settles after `ms`, or as soon as `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      };
      const timer = setTimeout(end, ms);
      signal.addEventListener("abort", end, { once: true });
    }),
};

/** The system clock with `now()` from a monotonic source, so a wall clock set back or forward cannot stretch or cut a wait. */
export const monotonicClock: Clock = { now: () => performance.now(), sleep: systemClock.sleep };

/** How polling ended: the job finished, or the wait ran out or was cancelled with this latest status. */
export interface Polled {
  readonly status: unknown;
  readonly finished: boolean;
}

export interface Waiting {
  /** When the call started, by `clock`. */
  readonly startedAt: number;
  /** `--wait`, in seconds. */
  readonly waitS: number;
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

const ABANDONED: unique symbol = Symbol("abandoned");

/** `work`, or `ABANDONED` once `signal` aborts, whether `work` then hangs or fails. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof ABANDONED> {
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<typeof ABANDONED>((resolve) => {
    onAbort = () => resolve(ABANDONED);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  // A check that fails once the signal fired failed because it was cancelled: the call ends with the latest status.
  const settled = work.catch((error: unknown): typeof ABANDONED => {
    if (signal.aborted) return ABANDONED;
    throw error;
  });
  return Promise.race([settled, aborted]).finally(() =>
    signal.removeEventListener("abort", onAbort),
  );
}

/**
 * Runs `check` until `done`, sleeping with backoff in between, until the wait ends or the signal fires.
 * The first check always runs, to its end, so a signal before a status was seen ends the call as that check fails;
 * every later check starts before the deadline.
 */
export async function poll(
  check: () => Promise<unknown>,
  done: (status: unknown) => boolean,
  { startedAt, waitS, clock, signal }: Waiting,
): Promise<Polled> {
  const deadline = startedAt + waitS * MS_PER_S;
  let interval = POLL_START_MS;
  let latest: { readonly status: unknown } | undefined;
  for (;;) {
    const status = latest ? await unlessAborted(check(), signal) : await check();
    if (status === ABANDONED) return { status: latest?.status, finished: false };
    if (done(status)) return { status, finished: true };
    latest = { status };
    const left = deadline - clock.now();
    if (left <= 0 || signal.aborted) return { status, finished: false };
    await clock.sleep(Math.min(interval, left), signal);
    if (signal.aborted || clock.now() >= deadline) return { status, finished: false };
    interval = Math.min(interval * 2, POLL_MAX_MS);
  }
}
