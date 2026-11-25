import type { CliInfo } from "./package.ts";

export const ExitCode = {
  ok: 0,
  failure: 1,
  usage: 2,
  notFound: 3,
  retryable: 4,
  permission: 5,
} as const;

type FailureClass = Exclude<keyof typeof ExitCode, "ok">;

export interface ErrorCodeDef {
  readonly exit: FailureClass;
  readonly description: string;
}

export type ErrorCodes = Readonly<Record<string, ErrorCodeDef>>;

export type FrameworkCode =
  | "INTERNAL"
  | "OUTPUT_INVALID"
  | "UNKNOWN_COMMAND"
  | "UNKNOWN_FLAG"
  | "MISSING_VALUE"
  | "UNEXPECTED_ARGUMENT"
  | "INVALID_INPUT"
  | "INVALID_JSON"
  | "STDIN_IS_TTY"
  | "UNKNOWN_FIELD"
  | "DRY_RUN_UNSUPPORTED"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_MISMATCH"
  | "MISSING_ENV"
  | "ENV_INVALID"
  | "ENV_FILE_UNREADABLE"
  | "UNAVAILABLE"
  | "UNANSWERED"
  | "CONNECTION_NOT_SECURE"
  | "CLI_TOO_OLD"
  | "UNSAFE_METHOD_IN_PLAN"
  | "FILE_NOT_FOUND"
  | "NOT_A_FILE"
  | "FILE_ACCESS_DENIED";

export const FRAMEWORK_ERRORS: Readonly<Record<FrameworkCode, ErrorCodeDef>> = {
  INTERNAL: { exit: "failure", description: "The command crashed; a bug in the CLI." },
  OUTPUT_INVALID: {
    exit: "failure",
    description:
      "The command returned data its output schema rejects or JSON cannot hold; a bug in the CLI.",
  },
  UNKNOWN_COMMAND: { exit: "usage", description: "No command has that name." },
  UNKNOWN_FLAG: { exit: "usage", description: "A flag the command does not take." },
  MISSING_VALUE: { exit: "usage", description: "A flag that takes a value was given none." },
  UNEXPECTED_ARGUMENT: {
    exit: "usage",
    description: "A positional argument the command does not take.",
  },
  INVALID_INPUT: { exit: "usage", description: "The input fails the command's input schema." },
  INVALID_JSON: { exit: "usage", description: "A value that must be JSON does not parse." },
  STDIN_IS_TTY: {
    exit: "usage",
    description: "--input - was given, but stdin is a terminal rather than a pipe.",
  },
  UNKNOWN_FIELD: { exit: "usage", description: "A --fields path the output schema rules out." },
  DRY_RUN_UNSUPPORTED: {
    exit: "usage",
    description: "--dry-run was given to a command that only reads.",
  },
  CONFIRMATION_REQUIRED: {
    exit: "usage",
    description: "A destructive command was called without --confirm naming its Target.",
  },
  CONFIRMATION_MISMATCH: {
    exit: "usage",
    description: "--confirm names something other than the destructive command's Target.",
  },
  MISSING_ENV: { exit: "usage", description: "A variable the command needs is not set." },
  ENV_INVALID: {
    exit: "usage",
    description: "A variable the command reads has a malformed value.",
  },
  ENV_FILE_UNREADABLE: {
    exit: "permission",
    description: "The env file in the CLI's config folder exists but cannot be read.",
  },
  UNAVAILABLE: {
    exit: "retryable",
    description:
      "The server could not be reached, or turned the request away; re-running the same call is safe.",
  },
  UNANSWERED: {
    exit: "failure",
    description:
      "A request that changes data got no answer, so it may have taken effect; check before re-running.",
  },
  CONNECTION_NOT_SECURE: {
    exit: "failure",
    description:
      "The server's certificate failed verification during the TLS handshake; re-running is safe but fails the same way until it is fixed.",
  },
  CLI_TOO_OLD: {
    exit: "failure",
    description:
      "The CLI's server refuses this version as older than the minimum it names; update the CLI, then re-run.",
  },
  UNSAFE_METHOD_IN_PLAN: {
    exit: "failure",
    description:
      "The command's plan sent a request whose method may change data; a bug in the CLI.",
  },
  FILE_NOT_FOUND: { exit: "usage", description: "No file at the given path." },
  NOT_A_FILE: { exit: "usage", description: "The given path is a directory or another non-file." },
  FILE_ACCESS_DENIED: { exit: "permission", description: "The file exists but cannot be read." },
};

export interface CliErrorOptions {
  readonly hint?: string;
  readonly details?: unknown;
  readonly cause?: unknown;
}

/** An expected failure. Its Exit Class comes from the running command's `errors` declaration of `code`. */
export class CliError extends Error {
  readonly code: string;
  readonly hint: string | undefined;
  readonly details: unknown;

  constructor(code: string, message: string, options: CliErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = "CliError";
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
  }
}

const raisedByFramework = new WeakMap<CliError, ErrorCodeDef>();

export function frameworkError(
  code: FrameworkCode,
  message: string,
  options: CliErrorOptions = {},
): CliError {
  const error = new CliError(code, message, options);
  raisedByFramework.set(error, FRAMEWORK_ERRORS[code]);
  return error;
}

/** The error to throw when the CLI's server names a minimum version above the running one; the CLI reads that from its own server's answer. */
export function cliTooOld(
  cli: Pick<CliInfo, "name" | "version" | "packageName">,
  minimum: string,
): CliError {
  const { name, version, packageName } = cli;
  const update = `\`${name} update\` where it was installed with setup`;
  const ways =
    packageName === null
      ? update
      : `${update}, or \`npx -y ${packageName}@latest\` with the same arguments`;
  return frameworkError(
    "CLI_TOO_OLD",
    `${name} ${version} is older than ${minimum}, the oldest version its server accepts.`,
    {
      hint: `Update ${name} to ${minimum} or later, then re-run: ${ways}.`,
      details: { minimum, current: version },
    },
  );
}

/** The `code` Node and undici set on a system error, such as `ENOENT`. */
export const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

/** How a caller gets back to a job a write job's `apply` started: the call that checks on it, or, when that call cannot be rendered, the status command and its input. */
export type WayBack =
  | { readonly kind: "line"; readonly line: string }
  | { readonly kind: "raw"; readonly command: string; readonly input: unknown };

/** The Error Line code of a call cancelled past its grace after it started a job; its exit code is the signal's. */
export const CANCELLED = "CANCELLED";

const wayBackHint = (way: WayBack): string =>
  way.kind === "line"
    ? `The job was started; check on it with: ${way.line}`
    : `The job was started; check on it with "${way.command}" and the input in details.job.`;

export interface Failure {
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
  readonly details?: unknown;
  readonly exit: FailureClass;
  /** Set for a failure the author did not expect, which is a bug they need to find. */
  readonly stack?: string;
}

export const BUG_HINT = "This is a bug in the CLI, not in how it was called.";

const stackOf = (error: unknown): { stack?: string } =>
  error instanceof Error && error.stack ? { stack: error.stack } : {};

/** A failure with the way back to the job; re-running the call would start the job again, so a retryable one is not. */
export function startedFailure(failure: Failure, way: WayBack): Failure {
  const back = wayBackHint(way);
  const details =
    way.kind === "raw"
      ? {
          details: {
            job: { command: way.command, input: way.input },
            ...(failure.details === undefined ? {} : { error: failure.details }),
          },
        }
      : {};
  if (failure.exit === "retryable") return { ...failure, ...details, exit: "failure", hint: back };
  return { ...failure, ...details, hint: failure.hint ? `${failure.hint} ${back}` : back };
}

/** A thrown value as the failure a caller sees, judged against the codes the running command declares. */
export function classify(error: unknown, declared: ErrorCodes, label: string): Failure {
  if (!(error instanceof CliError)) {
    return {
      code: "INTERNAL",
      message: error instanceof Error ? error.message : String(error),
      exit: FRAMEWORK_ERRORS.INTERNAL.exit,
      ...stackOf(error),
    };
  }
  const known =
    raisedByFramework.get(error) ??
    (Object.hasOwn(declared, error.code) ? declared[error.code] : undefined);
  if (!known) {
    return {
      code: "INTERNAL",
      message: `"${label}" failed with ${error.code}, which it does not declare in errors: ${error.message}`,
      hint: Object.hasOwn(FRAMEWORK_ERRORS, error.code)
        ? `${BUG_HINT} ${error.code} is a code the framework uses; declare a code of your own in the command's errors and throw that.`
        : `${BUG_HINT} Declare ${error.code} in the command's errors.`,
      details: { code: error.code },
      exit: FRAMEWORK_ERRORS.INTERNAL.exit,
      ...stackOf(error),
    };
  }
  return {
    code: error.code,
    message: error.message,
    ...(error.hint ? { hint: error.hint } : {}),
    ...(error.details === undefined ? {} : { details: error.details }),
    exit: known.exit,
  };
}
