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
