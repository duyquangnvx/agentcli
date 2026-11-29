import {
  CliError,
  type ErrorCodes,
  type FailureClass,
  FRAMEWORK_ERRORS,
  frameworkDefOf,
  frameworkError,
} from "./internal/errors.ts";
import { messageOf } from "./internal/message.ts";
import { registryFlag } from "./internal/registry.ts";
import type { CliInfo } from "./package.ts";

export {
  CliError,
  type CliErrorOptions,
  type ErrorCodeDef,
  type ErrorCodes,
  ExitCode,
  FRAMEWORK_ERRORS,
  type FrameworkCode,
  frameworkError,
} from "./internal/errors.ts";

const npxLatest = (packageName: string, registry: string | null): string =>
  [
    "npx",
    "-y",
    ...(registry === null ? [] : [registryFlag(packageName, registry)]),
    `${packageName}@latest`,
  ].join(" ");

/** The error to throw when the CLI's server names a minimum version above the running one; the CLI reads that from its own server's answer. */
export function cliTooOld(
  cli: Pick<CliInfo, "name" | "version" | "packageName" | "registry">,
  minimum: string,
): CliError {
  const { name, version, packageName, registry } = cli;
  const update = `\`${name} update\` where it was installed with setup`;
  const ways =
    packageName === null
      ? update
      : `${update}, or \`${npxLatest(packageName, registry)}\` with the same arguments`;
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
      message: messageOf(error),
      exit: FRAMEWORK_ERRORS.INTERNAL.exit,
      ...stackOf(error),
    };
  }
  const known =
    frameworkDefOf(error) ??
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
