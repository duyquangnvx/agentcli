/** Stable process exit codes. Agents branch on these before parsing output. */
export const ExitCode = {
  ok: 0,
  failure: 1,
  usage: 2,
  notFound: 3,
  retryable: 4,
  permission: 5,
} as const;

export type ExitClass = (typeof ExitCode)[keyof typeof ExitCode];

export interface ErrorCodeDef {
  exit: Exclude<keyof typeof ExitCode, "ok">;
  description: string;
}

export type FrameworkCode =
  | "INTERNAL"
  | "OUTPUT_INVALID"
  | "UNKNOWN_COMMAND"
  | "UNKNOWN_FLAG"
  | "UNKNOWN_FIELD"
  | "MISSING_VALUE"
  | "UNEXPECTED_ARGUMENT"
  | "INVALID_INPUT"
  | "INVALID_JSON"
  | "STDIN_IS_TTY"
  | "DRY_RUN_UNSUPPORTED"
  | "CONFIRMATION_REQUIRED"
  | "MISSING_ENV"
  | "ENV_INVALID"
  | "ENV_FILE_UNREADABLE"
  | "FILE_NOT_FOUND"
  | "NOT_A_FILE"
  | "FILE_ACCESS_DENIED"
  | "UNAVAILABLE"
  | "UNANSWERED";

export const FRAMEWORK_ERRORS: Readonly<Record<FrameworkCode, ErrorCodeDef>> = {
  INTERNAL: { exit: "failure", description: "The command crashed; a bug in the CLI." },
  OUTPUT_INVALID: {
    exit: "failure",
    description: "The command returned data its output schema rejects; a bug in the CLI.",
  },
  UNKNOWN_COMMAND: { exit: "usage", description: "No command has that name." },
  UNKNOWN_FLAG: { exit: "usage", description: "A flag or input field the command does not take." },
  UNKNOWN_FIELD: { exit: "usage", description: "A --fields path is not in the command's output." },
  MISSING_VALUE: { exit: "usage", description: "A flag that takes a value was given none." },
  UNEXPECTED_ARGUMENT: {
    exit: "usage",
    description: "A positional argument the command does not take.",
  },
  INVALID_INPUT: { exit: "usage", description: "The input fails the command's input schema." },
  INVALID_JSON: { exit: "usage", description: "A value that must be JSON does not parse." },
  STDIN_IS_TTY: { exit: "usage", description: "--input - was given, but stdin is not piped." },
  DRY_RUN_UNSUPPORTED: { exit: "usage", description: "--dry-run on a command that only reads." },
  CONFIRMATION_REQUIRED: {
    exit: "usage",
    description: "A destructive command was run without --yes.",
  },
  MISSING_ENV: { exit: "usage", description: "A required environment variable is not set." },
  ENV_INVALID: { exit: "usage", description: "An environment variable has an invalid value." },
  ENV_FILE_UNREADABLE: {
    exit: "permission",
    description: "The env file exists but cannot be read.",
  },
  FILE_NOT_FOUND: { exit: "usage", description: "No file at the given path." },
  NOT_A_FILE: { exit: "usage", description: "The given path is not a file." },
  FILE_ACCESS_DENIED: { exit: "permission", description: "The file exists but cannot be read." },
  UNAVAILABLE: {
    exit: "retryable",
    description: "The server could not be reached or asked for a later retry; re-running is safe.",
  },
  UNANSWERED: {
    exit: "failure",
    description: "A request that changes data got no answer; it may have taken effect.",
  },
};

export interface ErrorOptions {
  hint?: string;
  details?: unknown;
  exitCode?: ExitClass;
  cause?: unknown;
}

/** Throw from a command for any expected failure. Exit code 1 by default. */
export class CliError extends Error {
  readonly hint?: string;
  readonly details?: unknown;
  readonly exitCode: ExitClass;
  readonly code: string;

  constructor(code: string, message: string, options: ErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = "CliError";
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
    this.exitCode = options.exitCode ?? ExitCode.failure;
  }
}

/** The caller invoked the CLI wrongly; retrying with corrected arguments can succeed. Exit code 2. */
export class UsageError extends CliError {
  constructor(code: string, message: string, options: Omit<ErrorOptions, "exitCode"> = {}) {
    super(code, message, { ...options, exitCode: ExitCode.usage });
    this.name = "UsageError";
  }
}

export function frameworkError(
  code: FrameworkCode,
  message: string,
  options: Omit<ErrorOptions, "exitCode"> = {},
): CliError {
  return new CliError(code, message, {
    ...options,
    exitCode: ExitCode[FRAMEWORK_ERRORS[code].exit],
  });
}
