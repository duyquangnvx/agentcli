import { sleep } from "./internal/sleep.ts";

/** Time as `ctx.clock` and a job's wait read it; `cli.run` takes a fake one so a long wait runs instantly in a test. */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** Settles after `ms`, or as soon as `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const systemClock: Clock = { now: () => Date.now(), sleep };

/** The system clock with `now()` from a monotonic source, so a wall clock set back or forward cannot stretch or cut a wait. */
export const monotonicClock: Clock = { now: () => performance.now(), sleep: systemClock.sleep };
