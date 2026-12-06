import { z } from "zod";

import {
  CliError,
  type ErrorCodes,
  FRAMEWORK_ERRORS,
  type FrameworkCode,
  frameworkError,
} from "./errors.ts";
import { messageOf } from "./message.ts";

type Detail = string | number | boolean;

/** A failure as it crosses from a Loopback Grant's listener to the call that reports it: the error's code, message, hint and the details JSON carries as plain fields. */
export interface ListenerFailure {
  readonly kind: "failed";
  readonly code: string;
  readonly message: string;
  readonly hint?: string | undefined;
  readonly details?: Readonly<Record<string, Detail>> | undefined;
}

export const ListenerFailed: z.ZodType<ListenerFailure> = z.object({
  kind: z.literal("failed"),
  code: z.string().min(1),
  message: z.string(),
  hint: z.string().optional(),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const isDetail = (entry: [string, unknown]): entry is [string, Detail] =>
  typeof entry[1] === "string" || typeof entry[1] === "number" || typeof entry[1] === "boolean";

const detailsOf = (details: unknown): Readonly<Record<string, Detail>> =>
  typeof details === "object" && details !== null
    ? Object.fromEntries(Object.entries(details).filter(isDetail))
    : {};

const isFrameworkCode = (code: string): code is FrameworkCode =>
  Object.hasOwn(FRAMEWORK_ERRORS, code);

/** Encodes and decodes a listener's failure: `decode` gives back the error a code of `codes` or of the framework names, and any other as `fallback`, which an error that is not a `CliError` also encodes as. */
export interface ListenerFailures {
  encode(error: unknown): ListenerFailure;
  decode(failure: ListenerFailure): CliError;
}

export const listenerFailures = <C extends ErrorCodes>(
  codes: C,
  fallback: keyof C & string,
): ListenerFailures => ({
  encode: (error) => {
    if (!(error instanceof CliError)) {
      return {
        kind: "failed",
        code: fallback,
        message: `The listener failed: ${messageOf(error)}`,
      };
    }
    const details = detailsOf(error.details);
    return {
      kind: "failed",
      code: error.code,
      message: error.message,
      ...(error.hint === undefined ? {} : { hint: error.hint }),
      ...(Object.keys(details).length === 0 ? {} : { details }),
    };
  },
  decode: ({ code, message, hint, details }) => {
    const options = {
      ...(hint === undefined ? {} : { hint }),
      ...(details === undefined ? {} : { details }),
    };
    if (isFrameworkCode(code)) return frameworkError(code, message, options);
    return new CliError(Object.hasOwn(codes, code) ? code : fallback, message, options);
  },
});
