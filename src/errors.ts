/** Stable process exit codes. Agents branch on these before parsing output. */
export const ExitCode = { ok: 0, failure: 1, usage: 2 } as const;

export interface ErrorBody {
  /** Stable machine-readable code, e.g. `NOT_FOUND`. */
  code: string;
  message: string;
  /** What the caller should do next. */
  hint?: string;
  details?: unknown;
}

export type Envelope<T = unknown> = { ok: true; data: T } | { ok: false; error: ErrorBody };

export interface ErrorOptions {
  hint?: string;
  details?: unknown;
  exitCode?: number;
}

/** Throw from a command for any expected failure. Exit code 1 by default. */
export class CliError extends Error {
  readonly hint?: string;
  readonly details?: unknown;
  readonly exitCode: number;

  constructor(
    readonly code: string,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message);
    this.name = "CliError";
    this.hint = options.hint;
    this.details = options.details;
    this.exitCode = options.exitCode ?? ExitCode.failure;
  }

  toBody(): ErrorBody {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint !== undefined && { hint: this.hint }),
      ...(this.details !== undefined && { details: this.details }),
    };
  }
}

/** The caller invoked the CLI wrongly; retrying with corrected arguments can succeed. Exit code 2. */
export class UsageError extends CliError {
  constructor(code: string, message: string, options: Omit<ErrorOptions, "exitCode"> = {}) {
    super(code, message, { ...options, exitCode: ExitCode.usage });
    this.name = "UsageError";
  }
}
