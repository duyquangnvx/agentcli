import type { CtxFetch } from "./fetch.ts";
import type { Clock } from "./job.ts";

/** How long `onRunEnd` may take before the run prints its output without it. */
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

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Ends once the hook does, or once its grace runs out; logs either failure, never throws. */
export async function reportRunEnd(
  hook: OnRunEnd,
  run: RunEnd,
  ctx: Omit<RunEndContext, "signal" | "fetch">,
  fetchUnder: (signal: AbortSignal) => CtxFetch,
): Promise<void> {
  const grace = new AbortController();
  let open = true;
  const log = (message: string) => {
    if (open) ctx.log(message);
  };
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => {
      grace.abort();
      resolve("expired");
    }, RUN_END_GRACE_MS);
  });
  try {
    const ended = await Promise.race([
      Promise.resolve()
        .then(() =>
          hook(run, { ...ctx, log, signal: grace.signal, fetch: fetchUnder(grace.signal) }),
        )
        .then(() => "done" as const),
      expired,
    ]);
    if (ended === "expired") {
      ctx.log(`onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`);
    }
  } catch (error) {
    ctx.log(`onRunEnd failed: ${messageOf(error)}`);
  } finally {
    open = false;
    clearTimeout(timer);
  }
}
