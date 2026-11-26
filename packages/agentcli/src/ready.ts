import { closeSync, writeSync } from "node:fs";

import { type CliError, frameworkError } from "./errors.ts";

const READY_FD = "AGENTCLI_READY_FD";
const FILE_DESCRIPTOR = /^\d+$/;
const HINT = `Set ${READY_FD} to the number of a file descriptor open for writing, or unset it.`;

/** Writes one newline to the file descriptor `AGENTCLI_READY_FD` names, closes it and unsets the variable, so the process that spawned this one knows its signal handlers are installed. */
export function signalReady(env: NodeJS.ProcessEnv): CliError | undefined {
  const value = env[READY_FD];
  if (value === undefined) return undefined;
  Reflect.deleteProperty(env, READY_FD);
  if (!FILE_DESCRIPTOR.test(value)) {
    return frameworkError(
      "ENV_INVALID",
      `${READY_FD} is ${JSON.stringify(value)}, not a non-negative integer file descriptor.`,
      { hint: HINT },
    );
  }
  const fd = Number(value);
  try {
    writeSync(fd, "\n");
    closeSync(fd);
    return undefined;
  } catch (error) {
    return frameworkError(
      "ENV_INVALID",
      `${READY_FD} names file descriptor ${value}, which could not be written and closed: ${error instanceof Error ? error.message : String(error)}`,
      { hint: HINT, cause: error },
    );
  }
}
