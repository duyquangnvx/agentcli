import {
  BUG_HINT,
  CANCELLED,
  classify,
  type ErrorCodes,
  ExitCode,
  type Failure,
  frameworkError,
  startedFailure,
  type WayBack,
} from "./errors.ts";
import { openedPath } from "./files.ts";
import { messageOf } from "./internal/message.ts";
import { kebab } from "./schema.ts";

const MS_PER_SECOND = 1000;

/** The signals that cancel a call. */
export type SignalName = "SIGINT" | "SIGTERM";

// A shell's exit code for a process ended by a signal: 128 plus the signal's number.
export const SIGNAL_EXIT: Readonly<Record<SignalName, number>> = { SIGINT: 130, SIGTERM: 143 };

/** How long a call may take to end on its own after a signal, before it exits with its signal's `SIGNAL_EXIT`. */
export const CANCEL_GRACE_MS = 2000;

/** What every call prints, stated once in root help. */
export const OUTPUT_CONTRACT: string =
  "Output: piped or with --json, a success prints its data as one JSON value on stdout, null when there is none. " +
  'A list with more items, a job still running when its wait ends, or a write still waiting also writes {"next":{"command","cursor"?}}, ' +
  "the call that continues the result, as the last line of stderr: the next page, with its cursor, a check on the job, which waits again, " +
  "or the same write, which the caller repeats to go on. " +
  'A --dry-run prints what would change and writes {"dryRun":{"command"}}, the call that makes the change, as the last line of stderr. ' +
  "Every Command Line it prints is quoted for POSIX sh (sh, bash, zsh, Git Bash), not PowerShell or cmd.exe; " +
  "from another shell, run it under sh or pass the values with --input @file.json. " +
  "A failure prints nothing on stdout; the last line of stderr is " +
  '{"error":{"code","message","hint","retryable"}}; a write stopped part-way adds "applied", what it had changed. ' +
  "Logs go to stderr, before that line. " +
  "That last line is written before the data, so under 2>&1 it comes first. " +
  `SIGINT or SIGTERM cancels the call: it ends with its own outcome within ${CANCEL_GRACE_MS / MS_PER_SECOND} s, ` +
  `or else exits ${SIGNAL_EXIT.SIGINT} or ${SIGNAL_EXIT.SIGTERM} with no last line, ` +
  "unless it had started a job or reported what it changed: then the last line is a CANCELLED Error Line, " +
  "whose hint names the call that checks on the job, or which carries applied. " +
  `Exit codes: ${Object.entries(ExitCode)
    .map(([name, code]) => `${code} ${kebab(name).replace(/-/g, " ")}`)
    .join(", ")}.`;

/** The rest of a result: the call that continues it, and for a List Command the cursor it takes. */
export interface Next {
  readonly command: string;
  readonly cursor?: string;
}

/** What a dry run hands back: the call that makes the changes it printed. */
export interface DryRun {
  readonly command: string;
}

/** Why a result continues: a list with more items, a job still running, or a write still waiting. */
interface Continued {
  readonly by: "page" | "job" | "again";
  readonly next: Next;
}

const CONTINUED_TEXT: Readonly<Record<Continued["by"], string>> = {
  page: "more",
  job: "still running",
  again: "waiting",
};

/** How a call ended; only this module turns it into streams and an exit code. */
export type Outcome =
  | { readonly kind: "done"; readonly data: unknown; readonly continued?: Continued | undefined }
  | { readonly kind: "dryRun"; readonly changes: unknown; readonly dryRun: DryRun }
  | { readonly kind: "help"; readonly text: string }
  | { readonly kind: "failed"; readonly failure: Failure }
  | { readonly kind: "cancelled"; readonly signal: SignalName };

/** What a change's `apply` last reported through `ctx.applied`: the value, or why it fails the command's schema. */
export type AppliedPart =
  | { readonly kind: "valid"; readonly value: unknown }
  | { readonly kind: "invalid"; readonly why: string };

const APPLIED_HINT =
  "applied lists what the call had changed before it stopped; to finish, re-run with only the rest.";

export interface ErrorBody {
  /** Stable machine-readable code, e.g. `NOT_FOUND`. */
  readonly code: string;
  readonly message: string;
  /** What the caller should do next. */
  readonly hint?: string;
  readonly details?: unknown;
  readonly applied?: unknown;
  /** The same call may succeed later without changes. */
  readonly retryable: boolean;
}

export interface Mode {
  readonly json: boolean;
  /** The command's text for a person, used on a TTY. */
  readonly render?: ((data: unknown) => string) | undefined;
  /** Name the command and classify a failure in printing, such as one thrown from `render`. */
  readonly label: string;
  readonly errors: ErrorCodes;
  /** How to call the command: the hint of a usage failure that carries none. */
  readonly usage: string;
  /** Set once a write job's `apply` started a job: every failure and cancellation points back at it. */
  readonly started?: WayBack | undefined;
  readonly applied?: AppliedPart | undefined;
}

export interface Printed {
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  readonly exitCode: number;
  readonly data?: unknown;
  readonly error?: ErrorBody;
  readonly next?: Next;
  readonly dryRun?: DryRun;
  readonly failed?: Pick<Failure, "code" | "message">;
}

function printableFile(file: File): unknown {
  const path = openedPath(file);
  return path === undefined
    ? { name: file.name, size: file.size, type: file.type }
    : { path, size: file.size, type: file.type };
}

/** A value as its JSON shows it: a File or Blob, whose contents never print, as what describes it, an opened File by its path, and a FormData as its parts. */
export function printable(value: unknown): unknown {
  if (value instanceof FormData) return [...value].map(([name, part]) => ({ name, value: part }));
  if (value instanceof File) return printableFile(value);
  if (value instanceof Blob) return { size: value.size, type: value.type };
  return value;
}

const describeBlob = (_key: string, value: unknown): unknown => printable(value);

function bodyOf(failure: Failure, applied: AppliedPart | undefined): ErrorBody {
  return {
    code: failure.code,
    message: failure.message,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    ...(failure.details === undefined ? {} : { details: failure.details }),
    ...(applied?.kind === "valid" ? { applied: applied.value } : {}),
    retryable: failure.exit === "retryable",
  };
}

function serialisable(value: unknown): boolean {
  try {
    JSON.stringify(value, describeBlob);
    return true;
    // oxlint-disable-next-line eslint/preserve-caught-error -- what the value threw may quote its data or throw again, so it is dropped
  } catch {
    return false;
  }
}

/** The Error Line, without `details` or `applied` when they cannot be serialised, so a failure always ends with one. */
function errorLine(body: ErrorBody): { lines: readonly string[]; body: ErrorBody } {
  const { details, applied, ...rest } = body;
  const keptDetails = details === undefined || serialisable(details);
  const keptApplied = applied === undefined || serialisable(applied);
  const kept: ErrorBody = {
    ...rest,
    ...(details !== undefined && keptDetails ? { details } : {}),
    ...(applied !== undefined && keptApplied ? { applied } : {}),
  };
  return {
    lines: [
      ...(keptDetails
        ? []
        : [`The details of ${body.code} could not be serialised and were left out.`]),
      ...(keptApplied
        ? []
        : [`The Applied Part of ${body.code} could not be serialised and was left out.`]),
      JSON.stringify({ error: kept }, describeBlob),
    ],
    body: kept,
  };
}

const withHint = (failure: Failure, hint: string): Failure => ({
  ...failure,
  hint: failure.hint ? `${failure.hint} ${hint}` : hint,
});

function hinted(failure: Failure, mode: Mode): Failure {
  if (mode.started) return startedFailure(failure, mode.started);
  const usage =
    failure.exit === "usage" && failure.hint === undefined
      ? { ...failure, hint: mode.usage }
      : failure;
  return mode.applied?.kind === "valid" ? withHint(usage, APPLIED_HINT) : usage;
}

function printFailure(failure: Failure, mode: Pick<Mode, "json" | "applied">): Printed {
  const exitCode = ExitCode[failure.exit];
  const stack = failure.stack === undefined ? [] : [failure.stack];
  const failed = { code: failure.code, message: failure.message };
  const { applied } = mode;
  const invalid = applied?.kind === "invalid" ? [applied.why] : [];
  if (!mode.json) {
    const hint = failure.hint ? `\n  hint: ${failure.hint}` : "";
    const part =
      applied?.kind === "valid" && serialisable(applied.value)
        ? `\n  applied: ${JSON.stringify(applied.value, describeBlob)}`
        : "";
    return {
      stdout: [],
      stderr: [...invalid, `error [${failure.code}]: ${failure.message}${hint}${part}`, ...stack],
      exitCode,
      failed,
    };
  }
  const { lines, body } = errorLine(bodyOf(failure, applied));
  return { stdout: [], stderr: [...stack, ...invalid, ...lines], exitCode, error: body, failed };
}

/** `data` as JSON; `undefined` and a value whose JSON is undefined print as null. */
export function serialized(data: unknown, label: string, indent?: number): string {
  try {
    return JSON.stringify(data, describeBlob, indent) ?? "null";
  } catch (error) {
    throw frameworkError(
      "OUTPUT_INVALID",
      `"${label}" returned data JSON cannot hold: ${messageOf(error)}`,
      { hint: BUG_HINT, cause: error },
    );
  }
}

function printData(data: unknown, mode: Mode): Printed {
  try {
    if (mode.json) {
      const line = serialized(data, mode.label);
      return {
        stdout: [line],
        stderr: [],
        exitCode: ExitCode.ok,
        data: line === "null" ? null : data,
      };
    }
    const text = mode.render ? mode.render(data) : serialized(data, mode.label, 2);
    return { stdout: [text], stderr: [], exitCode: ExitCode.ok };
  } catch (error) {
    return printFailure(hinted(classify(error, mode.errors, mode.label), mode), mode);
  }
}

/** The data, with the Framework Line `next` on stderr when the result continues. */
function printDone(data: unknown, continued: Continued | undefined, mode: Mode): Printed {
  const printed = printData(data, mode);
  if (!continued || printed.exitCode !== ExitCode.ok) return printed;
  const { next } = continued;
  return mode.json
    ? { ...printed, stderr: [JSON.stringify({ next })], next }
    : { ...printed, stderr: [`${CONTINUED_TEXT[continued.by]}: ${next.command}`] };
}

/** The changes, with the Framework Line `dryRun` naming the call that makes them. */
function printDryRun(changes: unknown, dryRun: DryRun, mode: Mode): Printed {
  const printed = printData(changes, { ...mode, render: undefined });
  if (printed.exitCode !== ExitCode.ok) return printed;
  return mode.json
    ? { ...printed, stderr: [JSON.stringify({ dryRun })], dryRun }
    : { ...printed, stderr: ["dry run: nothing was changed", `run: ${dryRun.command}`] };
}

function cancelledAfter(mode: Mode): string | undefined {
  if (mode.started) return "after it started a job";
  return mode.applied ? "after it changed part of what it was asked to" : undefined;
}

/** No Framework Line, unless the call started a job or reported its Applied Part: then an Error Line names the way back to it or carries it. */
function printCancelled(signal: SignalName, mode: Mode): Printed {
  const exitCode = SIGNAL_EXIT[signal];
  const after = cancelledAfter(mode);
  if (!after) {
    const failed = { code: CANCELLED, message: `"${mode.label}" was cancelled by ${signal}.` };
    return { stdout: [], stderr: [], exitCode, failed };
  }
  const failure = hinted(
    {
      code: CANCELLED,
      message: `"${mode.label}" was cancelled by ${signal} ${after}.`,
      exit: "failure",
    },
    mode,
  );
  return { ...printFailure(failure, mode), exitCode };
}

export function print(outcome: Outcome, mode: Mode): Printed {
  switch (outcome.kind) {
    case "done":
      return printDone(outcome.data, outcome.continued, mode);
    case "dryRun":
      return printDryRun(outcome.changes, outcome.dryRun, mode);
    case "help":
      return { stdout: [outcome.text], stderr: [], exitCode: ExitCode.ok };
    case "failed":
      return printFailure(hinted(outcome.failure, mode), mode);
    case "cancelled":
      return printCancelled(outcome.signal, mode);
  }
}
