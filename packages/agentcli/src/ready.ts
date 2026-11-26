import { createConnection, type Socket } from "node:net";
import { isAbsolute } from "node:path";

import { z } from "zod";

import { type CliError, frameworkError } from "./errors.ts";

export const READY_SOCKET_VARIABLE = "AGENTCLI_READY_SOCKET";
const READY_BYTE = "\n";
const HINT = `Set ${READY_SOCKET_VARIABLE} to the absolute path of a Unix socket that is listening, or unset it.`;

const ReadySocket = z.string().refine(isAbsolute);

export const readySocketOf = (value: string): string | undefined => {
  const parsed = ReadySocket.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

export async function signalReady(
  value: string,
  signal: AbortSignal,
): Promise<CliError | undefined> {
  const path = readySocketOf(value);
  if (path === undefined) {
    return frameworkError(
      "ENV_INVALID",
      `${READY_SOCKET_VARIABLE} is ${JSON.stringify(value)}, not an absolute path to a socket.`,
      { hint: HINT },
    );
  }
  const failure = await sent(path, signal);
  return (
    failure &&
    frameworkError(
      "ENV_INVALID",
      `${READY_SOCKET_VARIABLE} names ${path}, which could not be reached: ${failure.message}`,
      { hint: HINT, cause: failure },
    )
  );
}

function sent(path: string, signal: AbortSignal): Promise<Error | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<Error | undefined>((resolve, reject) => {
    let socket: Socket;
    const done = (failure: Error | undefined) => {
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(failure);
    };
    const onAbort = () => done(undefined);
    try {
      socket = createConnection({ path }, () => {
        socket.write(READY_BYTE, (error) => done(error ?? undefined));
      });
    } catch (error) {
      if (error instanceof Error) resolve(error);
      else reject(error);
      return;
    }
    socket.once("error", done);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
