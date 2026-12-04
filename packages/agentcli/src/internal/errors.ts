export const ExitCode = {
  ok: 0,
  failure: 1,
  usage: 2,
  notFound: 3,
  retryable: 4,
  permission: 5,
} as const;

export type FailureClass = Exclude<keyof typeof ExitCode, "ok">;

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
  | "REPEATED_FLAG"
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
  | "FILE_ACCESS_DENIED"
  | "OUTPUT_NOT_WRITABLE";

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
  REPEATED_FLAG: {
    exit: "usage",
    description: "A flag that takes one value, or a record flag's key, was given more than once.",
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
  OUTPUT_NOT_WRITABLE: {
    exit: "permission",
    description:
      "The Output Folder cannot be created or written, such as in a read-only sandbox; the message names it, and the hint names AGENTCLI_OUTPUT_DIR and --output-dir.",
  },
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

export const frameworkDefOf = (error: CliError): ErrorCodeDef | undefined =>
  raisedByFramework.get(error);

export function frameworkError(
  code: FrameworkCode,
  message: string,
  options: CliErrorOptions = {},
): CliError {
  const error = new CliError(code, message, options);
  raisedByFramework.set(error, FRAMEWORK_ERRORS[code]);
  return error;
}

export interface Unavailable {
  readonly retryAt?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly cause?: unknown;
}

export function detailsOwning(
  details: Readonly<Record<string, unknown>> | undefined,
  key: string,
  value: string | undefined,
): { details?: Record<string, unknown> } {
  const all = Object.fromEntries(Object.entries(details ?? {}).filter(([name]) => name !== key));
  if (value !== undefined) all[key] = value;
  return Object.keys(all).length === 0 ? {} : { details: all };
}

export function unavailableError(
  message: string,
  { retryAt, details, cause }: Unavailable = {},
): CliError {
  return frameworkError("UNAVAILABLE", message, {
    hint: retryAt ? `Re-run the same command after ${retryAt}.` : "Re-run the same command later.",
    ...detailsOwning(details, "retryAt", retryAt),
    cause,
  });
}
