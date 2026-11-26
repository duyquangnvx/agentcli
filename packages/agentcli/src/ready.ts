import { createConnection } from "node:net";
import { isAbsolute } from "node:path";

import { z } from "zod";

import { type CliError, frameworkError } from "./errors.ts";

export const READY_SOCKET_VARIABLE = "AGENTCLI_READY_SOCKET";
const READY_BYTE = "\n";
const HINT = `Set ${READY_SOCKET_VARIABLE} to the absolute path of a Unix socket that is listening, or unset it.`;

const ReadySocket = z.string().refine(isAbsolute);

/** The socket path a value of `AGENTCLI_READY_SOCKET` names, or undefined when it is not an absolute path. */
export const readySocketOf = (value: string): string | undefined => {
  const parsed = ReadySocket.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** Sends one newline to the socket a value of `AGENTCLI_READY_SOCKET` names and closes the connection, so the process that spawned this one knows its signal handlers are installed. */
export async function signalReady(value: string): Promise<CliError | undefined> {
  const path = readySocketOf(value);
  if (path === undefined) {
    return frameworkError(
      "ENV_INVALID",
      `${READY_SOCKET_VARIABLE} is ${JSON.stringify(value)}, not an absolute path to a socket.`,
      { hint: HINT },
    );
  }
  const failure = await sent(path);
  return (
    failure &&
    frameworkError(
      "ENV_INVALID",
      `${READY_SOCKET_VARIABLE} names ${path}, which could not be reached: ${failure.message}`,
      { hint: HINT, cause: failure },
    )
  );
}

function sent(path: string): Promise<Error | undefined> {
  return new Promise((resolve, reject) => {
    try {
      const socket = createConnection({ path }, () => socket.end(READY_BYTE));
      socket.once("error", (error) => {
        socket.destroy();
        resolve(error);
      });
      socket.once("close", (hadError) => {
        if (!hadError) resolve(undefined);
      });
    } catch (error) {
      if (error instanceof Error) resolve(error);
      else reject(error);
    }
  });
}
