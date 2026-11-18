import { classify, ExitCode, type Failure } from "./errors.ts";

/** How a call ended; only this module turns it into streams and an exit code. */
export type Outcome =
  | { readonly kind: "done"; readonly data: unknown }
  | { readonly kind: "failed"; readonly failure: Failure };

export interface ErrorBody {
  /** Stable machine-readable code, e.g. `NOT_FOUND`. */
  readonly code: string;
  readonly message: string;
  /** What the caller should do next. */
  readonly hint?: string;
  readonly details?: unknown;
  /** The same call may succeed later without changes. */
  readonly retryable: boolean;
}

export interface Mode {
  readonly json: boolean;
  /** The command's text for a person, used on a TTY. */
  readonly render?: ((data: unknown) => string) | undefined;
  /** Names the command when a failure inside `render` is reported. */
  readonly label: string;
}

export interface Printed {
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  readonly exitCode: number;
  readonly data?: unknown;
  readonly error?: ErrorBody;
}

function describeBlob(_key: string, value: unknown): unknown {
  if (value instanceof File) return { name: value.name, size: value.size, type: value.type };
  if (value instanceof Blob) return { size: value.size, type: value.type };
  return value;
}

function bodyOf(failure: Failure): ErrorBody {
  return {
    code: failure.code,
    message: failure.message,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    ...(failure.details === undefined ? {} : { details: failure.details }),
    retryable: failure.exit === "retryable",
  };
}

function printFailure(failure: Failure, json: boolean): Printed {
  const body = bodyOf(failure);
  const exitCode = ExitCode[failure.exit];
  const stack = failure.stack === undefined ? [] : [failure.stack];
  if (!json) {
    const hint = body.hint ? `\n  hint: ${body.hint}` : "";
    return {
      stdout: [],
      stderr: [`error [${body.code}]: ${body.message}${hint}`, ...stack],
      exitCode,
    };
  }
  return { stdout: [], stderr: [...stack, JSON.stringify({ error: body })], exitCode, error: body };
}

function printData(data: unknown, mode: Mode): Printed {
  if (mode.json) {
    const line = JSON.stringify(data, describeBlob);
    return {
      stdout: [line ?? "null"],
      stderr: [],
      exitCode: ExitCode.ok,
      data: line === undefined ? null : data,
    };
  }
  try {
    const text = mode.render ? mode.render(data) : JSON.stringify(data, describeBlob, 2);
    return { stdout: [text ?? "null"], stderr: [], exitCode: ExitCode.ok };
  } catch (error) {
    return printFailure(classify(error, {}, mode.label), false);
  }
}

export function print(outcome: Outcome, mode: Mode): Printed {
  switch (outcome.kind) {
    case "done":
      return printData(outcome.data, mode);
    case "failed":
      return printFailure(outcome.failure, mode.json);
  }
}
