import { availableParallelism } from "node:os";

export interface Limits {
  readonly callDeadlineMs: number;
  readonly jobWaitMs: number;
  readonly killGraceMs: number;
  readonly maxParallelCalls: number;
}

export const DEFAULT_LIMITS: Limits = {
  callDeadlineMs: 10_000,
  jobWaitMs: 40_000,
  killGraceMs: 5_000,
  maxParallelCalls: availableParallelism(),
};
