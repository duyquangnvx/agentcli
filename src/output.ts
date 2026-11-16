import { CliError, ExitCode } from "./errors.js";
import type { Outcome } from "./invoke.js";
import { kebab, project } from "./util.js";

export interface ErrorBody {
  /** Stable machine-readable code, e.g. `NOT_FOUND`. */
  code: string;
  message: string;
  /** What the caller should do next. */
  hint?: string;
  details?: unknown;
  /** The same call may succeed later without changes. Derived from the exit code. */
  retryable: boolean;
}

/** The input and command line that fetch the rest of a truncated result. */
export interface Next {
  input: unknown;
  command: string;
}

export type SuccessExtras =
  | { dryRun?: never; next?: never }
  | { dryRun: true; next?: never }
  | { dryRun?: never; next: Next };

export type Envelope<T = unknown> =
  | ({ ok: true; data: T } & SuccessExtras)
  | { ok: false; error: ErrorBody };

export const OUTPUT_CONTRACT: string =
  'Output: piped or with --json, stdout is one JSON line: {"ok":true,"data":…} or ' +
  '{"ok":false,"error":{"code","message","hint","retryable"}}. A partial result adds "next" with the ' +
  'command that fetches the rest; a --dry-run result adds "dryRun":true. Logs go to stderr. ' +
  `Exit codes: ${Object.entries(ExitCode)
    .map(([name, code]) => `${code} ${kebab(name).replace(/-/g, " ")}`)
    .join(", ")}.`;

/** `text` is help, printed as is in both modes. */
export type Result =
  | Outcome
  | { kind: "text"; text: string }
  | {
      kind: "error";
      error: unknown;
      /** Shown when a usage error carries no hint of its own. */
      usageHint: string;
    };

export interface Mode {
  json: boolean;
  /** Dot-paths from `--fields`; when set, `render` is skipped so the projection is what gets shown. */
  fields?: readonly string[];
  render?(data: unknown): string;
}

export interface Output {
  stdout: string[];
  stderr: string[];
  exitCode: number;
  envelope?: Envelope;
}

export function usageHint(label: string, usage?: string): string {
  return usage
    ? `Usage: ${usage}. Run "${label} --help" for flags and examples.`
    : `Run "${label} --help" for usage.`;
}

function errorBody(
  error: unknown,
  usageHint: string,
): { body: ErrorBody; exitCode: number } {
  const known =
    error instanceof CliError
      ? error
      : new CliError(
          "INTERNAL",
          error instanceof Error ? error.message : String(error),
        );
  const hint =
    known.exitCode === ExitCode.usage && !known.hint ? usageHint : known.hint;
  const body: ErrorBody = {
    code: known.code,
    message: known.message,
    ...(hint !== undefined && { hint }),
    ...(known.details !== undefined && { details: known.details }),
    retryable: known.exitCode === ExitCode.retryable,
  };
  return { body, exitCode: known.exitCode };
}

// An unexpected error is a bug in the CLI, and its stack is what the author needs to find it.
const stackOf = (error: unknown): string[] =>
  !(error instanceof CliError) && error instanceof Error && error.stack
    ? [error.stack]
    : [];

export function toOutput(
  result: Readonly<Result>,
  mode: Readonly<Mode>,
): Output {
  if (result.kind === "text")
    return { stdout: [result.text], stderr: [], exitCode: ExitCode.ok };

  if (result.kind === "error") {
    const { body, exitCode } = errorBody(result.error, result.usageHint);
    const stack = stackOf(result.error);
    if (!mode.json) {
      return {
        stdout: [],
        stderr: [
          `error [${body.code}]: ${body.message}${body.hint ? `\n  hint: ${body.hint}` : ""}`,
          ...stack,
        ],
        exitCode,
      };
    }
    const envelope: Envelope = { ok: false, error: body };
    return {
      stdout: [JSON.stringify(envelope)],
      stderr: stack,
      exitCode,
      envelope,
    };
  }

  const shown = result.kind === "dryRun" ? result.changes : result.data;
  const data = mode.fields ? project(shown, mode.fields) : shown;
  const extras: SuccessExtras =
    result.kind === "dryRun"
      ? { dryRun: true }
      : result.next
        ? { next: result.next }
        : {};
  if (mode.json) {
    const envelope: Envelope = { ok: true, ...extras, data: data ?? null };
    return {
      stdout: [JSON.stringify(envelope)],
      stderr: [],
      exitCode: ExitCode.ok,
      envelope,
    };
  }

  const render =
    result.kind === "done" && !mode.fields ? mode.render : undefined;
  const stderr =
    result.kind === "dryRun"
      ? ["dry run: nothing was changed"]
      : result.next
        ? [`more: ${result.next.command}`]
        : [];
  return {
    stdout: [render ? render(data) : JSON.stringify(data, null, 2)],
    stderr,
    exitCode: ExitCode.ok,
  };
}
