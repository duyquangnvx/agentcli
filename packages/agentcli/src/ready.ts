import { closeSync, writeSync } from "node:fs";

import { z } from "zod";

import { type CliError, frameworkError } from "./errors.ts";

export const READY_FD_VARIABLE = "AGENTCLI_READY_FD";
const FIRST_FREE_FD = 3;
const MAX_INT32_FD = 2 ** 31 - 1;
const HINT = `Set ${READY_FD_VARIABLE} to the number of a file descriptor from ${FIRST_FREE_FD} up, open for writing, or unset it.`;

const ReadyFd = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().min(FIRST_FREE_FD).max(MAX_INT32_FD));

/** The file descriptor a value of `AGENTCLI_READY_FD` names, or undefined when it names none the readiness signal may use. */
export const readyFdOf = (value: string): number | undefined => {
  const parsed = ReadyFd.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** Writes one newline to the file descriptor a value of `AGENTCLI_READY_FD` names and closes it, so the process that spawned this one knows its signal handlers are installed. */
export function signalReady(value: string): CliError | undefined {
  const fd = readyFdOf(value);
  if (fd === undefined) {
    return frameworkError(
      "ENV_INVALID",
      `${READY_FD_VARIABLE} is ${JSON.stringify(value)}, not a file descriptor from ${FIRST_FREE_FD} to ${MAX_INT32_FD}.`,
      { hint: HINT },
    );
  }
  const unwritten = failureOf(() => writeSync(fd, "\n"));
  const unclosed = failureOf(() => closeSync(fd));
  const failures = [unwritten, unclosed].filter((error) => error !== undefined);
  const [first, second] = failures;
  if (first === undefined) return undefined;
  return frameworkError(
    "ENV_INVALID",
    `${READY_FD_VARIABLE} names file descriptor ${fd}, which could not be ${unwritten ? "written" : "closed"}: ${failures.map((error) => error.message).join("; then ")}`,
    {
      hint: HINT,
      cause:
        second === undefined ? first : new AggregateError(failures, "Writing and closing failed."),
    },
  );
}

function failureOf(effect: () => void): Error | undefined {
  try {
    effect();
    return undefined;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
}
