import type { Call, Exited } from "./call.ts";
import { hasKey, lastLine, parseJson } from "./framework-line.ts";

export const SIGTERM_AFTER_MS = 1_000;
const CANCEL_GRACE_MS = 2_000;
const GRACE_SLACK_MS = 500;
const EXIT_SLACK_MS = 1_000;
const SIGTERM_EXIT_CODE = 143;
const FRAMEWORK_LINE_KEYS = ["error", "next", "dryRun"] as const;
const CR = "\r";

/** How long the call that gets SIGTERM may run, from its start. */
export const SIGTERM_DEADLINE_MS: number = SIGTERM_AFTER_MS + CANCEL_GRACE_MS + EXIT_SLACK_MS;

interface SigtermFinding {
  readonly check: "sigterm-grace";
  readonly expected: string;
  readonly actual: string;
}

/** An own call this long could still be running when the grace after a SIGTERM sent at `SIGTERM_AFTER_MS` ends. */
export const outlivesSigterm = (c: Call): c is Exited =>
  c.kind === "exited" && c.ms >= SIGTERM_AFTER_MS + CANCEL_GRACE_MS;

export const stillRunning = (): SigtermFinding => ({
  check: "sigterm-grace",
  expected: `exits within ${CANCEL_GRACE_MS + EXIT_SLACK_MS} ms after SIGTERM`,
  actual: "still running; killed",
});

const hasFrameworkLine = (stderr: string): boolean =>
  stderr
    .split("\n")
    .filter((line) => !line.includes(CR))
    .map(parseJson)
    .some((value) => FRAMEWORK_LINE_KEYS.some((key) => hasKey(value, key)));

/** Judges `own`, the example's call with no signal, and `signalled`, the same call sent SIGTERM. */
export function afterSigterm(own: Exited, signalled: Exited): SigtermFinding[] {
  const fail = (expected: string, actual: string): SigtermFinding[] => [
    { check: "sigterm-grace", expected, actual },
  ];
  if (own.signal === undefined && own.exitCode === SIGTERM_EXIT_CODE) {
    return fail(
      `an exit code other than ${SIGTERM_EXIT_CODE} when no signal is sent`,
      `exit code ${SIGTERM_EXIT_CODE} with no signal sent`,
    );
  }
  const afterMs = Math.round(signalled.afterSigtermMs ?? 0);
  if (signalled.signal !== undefined) {
    return fail(
      "an exit of its own after SIGTERM, not death by the signal",
      `killed by ${signalled.signal} after ${afterMs} ms`,
    );
  }
  const actual = `exit code ${signalled.exitCode} after ${afterMs} ms: ${lastLine(signalled.stderr)}`;
  if (afterMs > CANCEL_GRACE_MS + EXIT_SLACK_MS) return fail(stillRunning().expected, actual);
  const frameworkLine = hasFrameworkLine(signalled.stderr);
  if (afterMs > CANCEL_GRACE_MS + GRACE_SLACK_MS) {
    return signalled.exitCode === SIGTERM_EXIT_CODE && !frameworkLine
      ? []
      : fail(
          `exit code ${SIGTERM_EXIT_CODE} with no Framework Line, once ${CANCEL_GRACE_MS} ms pass after SIGTERM`,
          actual,
        );
  }
  return signalled.exitCode === SIGTERM_EXIT_CODE && frameworkLine
    ? fail(`no Framework Line with exit code ${SIGTERM_EXIT_CODE} after SIGTERM`, actual)
    : [];
}
