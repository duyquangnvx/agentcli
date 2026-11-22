import type { Call, Exited } from "./call.ts";
import { hasKey, lastJson, lastLine } from "./framework-line.ts";

export const SIGTERM_AFTER_MS = 1_000;
const CANCEL_GRACE_MS = 2_000;
const GRACE_SLACK_MS = 500;
const SIGTERM_EXIT_CODE = 143;
const FRAMEWORK_LINE_KEYS = ["error", "next", "dryRun"] as const;

interface SigtermFinding {
  readonly check: "sigterm-grace";
  readonly expected: string;
  readonly actual: string;
}

/** A call that ran this long could still be running once the grace after a SIGTERM sent at `SIGTERM_AFTER_MS` ends. */
export const outlivesSigterm = (c: Call): c is Exited =>
  c.kind === "exited" && c.ms >= SIGTERM_AFTER_MS + CANCEL_GRACE_MS;

export function afterSigterm(c: Exited): SigtermFinding[] {
  const afterMs = c.afterSigtermMs ?? 0;
  const frameworkLine = FRAMEWORK_LINE_KEYS.some((key) => hasKey(lastJson(c.stderr), key));
  const fail = (expected: string): SigtermFinding[] => [
    {
      check: "sigterm-grace",
      expected,
      actual: `exit code ${c.exitCode} after ${afterMs} ms: ${lastLine(c.stderr)}`,
    },
  ];
  if (afterMs > CANCEL_GRACE_MS + GRACE_SLACK_MS) {
    return c.exitCode === SIGTERM_EXIT_CODE && !frameworkLine
      ? []
      : fail(
          `exit code ${SIGTERM_EXIT_CODE} with no Framework Line, once ${CANCEL_GRACE_MS} ms pass after SIGTERM`,
        );
  }
  return c.exitCode === SIGTERM_EXIT_CODE && frameworkLine
    ? fail(`no Framework Line with exit code ${SIGTERM_EXIT_CODE} after SIGTERM`)
    : [];
}
