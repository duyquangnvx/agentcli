import { jsonOrUndefined } from "../internal/json.ts";
import type { Call, Exited } from "./call.ts";
import {
  CANCEL_GRACE_MS,
  DISPOSE_GRACE_MS,
  FRAMEWORK_LINE_KEYS,
  SIGTERM_EXIT_CODE,
} from "./contract.ts";
import { hasKey, lastLine } from "./framework-line.ts";

export const SIGTERM_AFTER_MS = 2_000;
const CANDIDATE_MS = 3_000;
const GRACE_SLACK_MS = 500;
const EXIT_SLACK_MS = 1_000;

/** How long the call may run after SIGTERM: the kernel's grace, then the disposes' shared grace, then slack. */
export const KILL_AFTER_SIGTERM_MS: number = CANCEL_GRACE_MS + DISPOSE_GRACE_MS + EXIT_SLACK_MS;

interface SigtermFinding {
  readonly check: "sigterm-grace";
  readonly expected: string;
  readonly actual: string;
}

/** An own call this long after its readiness signal is probed; one that then ends before `SIGTERM_AFTER_MS` gets no verdict. */
export const outlivesSigterm = (c: Call): c is Exited =>
  c.kind === "exited" && c.readyMs !== undefined && c.readyMs >= CANDIDATE_MS;

const NEVER_READY =
  "a readiness signal on AGENTCLI_READY_SOCKET, then an exit of its own after SIGTERM";

export const neverReadyWithin = (deadlineMs: number): SigtermFinding => ({
  check: "sigterm-grace",
  expected: NEVER_READY,
  actual: `never signalled ready within ${deadlineMs} ms; killed`,
});

export const killedWithoutSigterm = (
  deadlineMs: number,
  exitCode: number | undefined,
): SigtermFinding => ({
  check: "sigterm-grace",
  expected: `exits within ${deadlineMs} ms`,
  actual:
    exitCode === undefined
      ? `still running at the ${deadlineMs} ms deadline, before SIGTERM was sent; killed`
      : `exit code ${exitCode}, but its stdout or stderr stayed open until the ${deadlineMs} ms deadline; killed`,
});

export const stillRunning = (): SigtermFinding => ({
  check: "sigterm-grace",
  expected: `exits within ${KILL_AFTER_SIGTERM_MS} ms after SIGTERM`,
  actual: "still running; killed",
});

const hasFrameworkLine = (stderr: string): boolean =>
  stderr
    .split(/\r?\n/)
    .map(jsonOrUndefined)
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
      `killed by ${signalled.signal} after ${afterMs} ms: the command's own process died from the signal; a wrapper in \`command\` must exec the CLI or forward signals to it`,
    );
  }
  const actual = `exit code ${signalled.exitCode} after ${afterMs} ms: ${lastLine(signalled.stderr)}`;
  if (afterMs > KILL_AFTER_SIGTERM_MS) return fail(stillRunning().expected, actual);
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
