import { type Clock, systemClock } from "./clock.ts";

/** The signals that cancel a call. */
export type SignalName = "SIGINT" | "SIGTERM";

/** A shell's exit code for a process ended by a signal: 128 plus the signal's number. */
export const SIGNAL_EXIT: Readonly<Record<SignalName, number>> = { SIGINT: 130, SIGTERM: 143 };

/** How long a call may take to end on its own after a signal, before it exits with its signal's `SIGNAL_EXIT`. */
export const CANCEL_GRACE_MS = 2000;

const DISPOSE_GRACE_MS = 2000;

const RUN_END_GRACE_MS = 2000;

const QUIET_END_MS = CANCEL_GRACE_MS + DISPOSE_GRACE_MS;

/** The signal a cancelled call names: its abort reason, `"SIGINT"` or else `"SIGTERM"`. */
export const signalOf = (signal: AbortSignal): SignalName =>
  signal.reason === "SIGINT" ? "SIGINT" : "SIGTERM";

/** What `Grace.within` gives when the budget runs out before the work settles. */
export const LATE: unique symbol = Symbol("late");

/**
 * One phase's budget of `ms` from when the phase began, waited for on a real timer and measured on the call's wait clock.
 * `within(work)` gives `work`'s value, or `LATE` once the budget runs out first, and leaves no timer behind.
 * `over()` tells whether the budget has run out by the wait clock, even when code blocking the event loop kept the timer from firing.
 */
export interface Grace {
  readonly ms: number;
  within<T>(work: Promise<T>): Promise<T | typeof LATE>;
  over(): boolean;
}

export interface CancelledOutcome {
  readonly kind: "cancelled";
  readonly signal: SignalName;
}

interface CallEnd {
  readonly cancelled: boolean;
  readonly endsWithErrorLine: boolean;
}

/**
 * The call's timeline after SIGINT or SIGTERM: the Cancel Grace, the disposes' shared grace, and `onRunEnd`'s budget.
 *
 * - `expired` settles once the Cancel Grace runs out and every scope `adopt` was given is closed.
 * - `track` hands it work `onRunEnd` waits for, as a `create` whose Resource must be disposed.
 * - `disposing()` starts a dispose grace of its whole cap. The disposes start by the time the Cancel Grace runs out,
 *   so a cancelled call ends within both; a `create` that finished past the shared grace gets a grace of its own.
 * - `runEnd` gives `onRunEnd` the smaller of its cap and what is left of the timeline since the signal, or its cap
 *   with no signal, once the tracked work settled within what is left. A cancelled call that ends with no Framework
 *   Line has its timeline run through the disposes' grace; one that keeps its outcome, or ends with an Error Line
 *   pointing back at a job it started or carrying its Applied Part, has only the Cancel Grace.
 * - `stop` ends the Cancel Grace once the call has its outcome.
 */
export interface CallDeadline {
  readonly expired: Promise<CancelledOutcome>;
  adopt(close: () => Promise<void>): void;
  track(work: Promise<unknown>): void;
  disposing(): Grace;
  runEnd(ended: CallEnd): Promise<Grace>;
  stop(): void;
}

/** Watches `signal` for one call: each phase waits on a real timer, and what is left of it is measured with `clock`. */
export function watchDeadline(signal: AbortSignal, clock: Pick<Clock, "now">): CallDeadline {
  const stopped = new AbortController();
  let closers: readonly (() => Promise<void>)[] = [];
  let works: readonly Promise<unknown>[] = [];
  let signalledAt: number | undefined;
  let onAbort: () => void = () => undefined;

  const grace = (ms: number): Grace => {
    const startedAt = clock.now();
    return {
      ms,
      over: () => clock.now() - startedAt >= ms,
      async within(work) {
        if (ms === Infinity) return work;
        const ended = new AbortController();
        try {
          return await Promise.race([
            work,
            systemClock
              .sleep(Math.max(0, ms - (clock.now() - startedAt)), ended.signal)
              .then((): typeof LATE => LATE),
          ]);
        } finally {
          ended.abort();
        }
      },
    };
  };
  const leftOf = (endMs: number): number =>
    signalledAt === undefined ? Infinity : Math.max(0, endMs - (clock.now() - signalledAt));
  const drained = async (): Promise<void> => {
    let waited: readonly Promise<unknown>[] = [];
    while (waited.length < works.length) {
      waited = works;
      await Promise.allSettled(waited);
    }
  };

  const expired = new Promise<CancelledOutcome>((resolve) => {
    onAbort = () => {
      signalledAt = clock.now();
      void systemClock.sleep(CANCEL_GRACE_MS, stopped.signal).then(async () => {
        if (stopped.signal.aborted) return;
        for (const close of closers) await close();
        resolve({ kind: "cancelled", signal: signalOf(signal) });
      });
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });

  return {
    expired,
    adopt: (close) => {
      closers = [...closers, close];
    },
    track: (work) => {
      works = [...works, work];
    },
    disposing: () => grace(DISPOSE_GRACE_MS),
    async runEnd({ cancelled, endsWithErrorLine }) {
      const endMs = cancelled && !endsWithErrorLine ? QUIET_END_MS : CANCEL_GRACE_MS;
      await grace(leftOf(endMs)).within(drained());
      return grace(Math.min(RUN_END_GRACE_MS, leftOf(endMs)));
    },
    stop: () => {
      stopped.abort();
      signal.removeEventListener("abort", onAbort);
    },
  };
}

/** Thrown to stop a call that a signal cancelled before its command started, or while the framework wrote for it. */
export class Cancelled extends Error {
  readonly signal: SignalName;

  constructor(signal: SignalName) {
    super(`The call was cancelled by ${signal}.`);
    this.name = "Cancelled";
    this.signal = signal;
  }
}

/** `work`, unless the signal comes first, as when reading a stdin that never ends. */
export function beforeSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Cancelled(signalOf(signal)));
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Cancelled(signalOf(signal)));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}
