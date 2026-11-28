import { isAbsolute } from "node:path";

import { z } from "zod";

export const READY_SOCKET_VARIABLE = "AGENTCLI_READY_SOCKET";

export const READY_BYTE = 0x0a;

const ReadySocket = z.string().refine(isAbsolute);

export const readySocketOf = (value: string): string | undefined => {
  const parsed = ReadySocket.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};
