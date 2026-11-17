import { CliError, ExitCode, frameworkError } from "./errors.ts";
import { project } from "./fields.ts";
import { kebab } from "./schema.ts";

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

/** Where a List Command's result continues: the cursor, and the same call with `--cursor` set. */
export interface Next {
  cursor: string;
  command: string;
}

export type Outcome =
  | { kind: "dryRun"; changes: unknown }
  | { kind: "done"; data: unknown; next?: Next };

export const OUTPUT_CONTRACT: string =
  "Output: piped or with --json, a success prints its data as one JSON value on stdout, null when there is none. " +
  'A list with more items also writes {"next":{"cursor","command"}}, with the command that fetches the next page, as the last line of stderr; ' +
  'a --dry-run prints the changes and writes {"dryRun":true} as the last line of stderr. ' +
  "A failure prints nothing on stdout; the last line of stderr is " +
  '{"error":{"code","message","hint","retryable"}}. Logs go to stderr, before that line. ' +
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
  data?: unknown;
  error?: ErrorBody;
  next?: Next;
  dryRun?: true;
}

export function usageHint(label: string, usage?: string): string {
  return usage
    ? `Usage: ${usage}. Run "${label} --help" for flags and examples.`
    : `Run "${label} --help" for usage.`;
}

function errorBody(error: unknown, usageHint: string): { body: ErrorBody; exitCode: number } {
  const known =
    error instanceof CliError
      ? error
      : frameworkError("INTERNAL", error instanceof Error ? error.message : String(error));
  const hint = known.exitCode === ExitCode.usage && !known.hint ? usageHint : known.hint;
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
  !(error instanceof CliError) && error instanceof Error && error.stack ? [error.stack] : [];

export function toOutput(result: Readonly<Result>, mode: Readonly<Mode>): Output {
  if (result.kind === "text") return { stdout: [result.text], stderr: [], exitCode: ExitCode.ok };
  if (result.kind === "error") return errorOutput(result, mode);
  return successOutput(result, mode);
}

function errorOutput(result: Extract<Result, { kind: "error" }>, mode: Readonly<Mode>): Output {
  const { body, exitCode } = errorBody(result.error, result.usageHint);
  const stack = stackOf(result.error);
  if (!mode.json) {
    const hint = body.hint ? `\n  hint: ${body.hint}` : "";
    return {
      stdout: [],
      stderr: [`error [${body.code}]: ${body.message}${hint}`, ...stack],
      exitCode,
    };
  }
  return { stdout: [], stderr: [...stack, JSON.stringify({ error: body })], exitCode, error: body };
}

function describeBlob(_key: string, value: unknown): unknown {
  if (value instanceof File) return { name: value.name, size: value.size, type: value.type };
  if (value instanceof Blob) return { size: value.size, type: value.type };
  return value;
}

function successOutput(result: Readonly<Outcome>, mode: Readonly<Mode>): Output {
  const shown = result.kind === "dryRun" ? result.changes : result.data;
  const data = mode.fields ? project(shown, mode.fields) : shown;
  if (mode.json) return jsonSuccess(result, data);
  const render = result.kind === "done" && !mode.fields ? mode.render : undefined;
  return {
    stdout: [render ? render(data) : (JSON.stringify(data, describeBlob, 2) ?? "null")],
    stderr: noticesOf(result),
    exitCode: ExitCode.ok,
  };
}

function jsonSuccess(result: Readonly<Outcome>, data: unknown): Output {
  const line = JSON.stringify(data, describeBlob);
  const output: Output = {
    stdout: [line ?? "null"],
    stderr: [],
    exitCode: ExitCode.ok,
    data: line === undefined ? null : data,
  };
  if (result.kind === "dryRun") {
    return { ...output, stderr: [JSON.stringify({ dryRun: true })], dryRun: true };
  }
  if (result.next) {
    return { ...output, stderr: [JSON.stringify({ next: result.next })], next: result.next };
  }
  return output;
}

function noticesOf(result: Readonly<Outcome>): string[] {
  if (result.kind === "dryRun") return ["dry run: nothing was changed"];
  return result.next ? [`more: ${result.next.command}`] : [];
}
