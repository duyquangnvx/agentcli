import { createServer, type Server } from "node:http";
import type { Server as HttpsServer } from "node:https";

export type Handler = Parameters<typeof createServer>[1];

/** `server` listening on a free local port, closed once `use` ends. */
export async function listening<T>(
  server: Server | HttpsServer,
  scheme: "http" | "https",
  use: (origin: string) => Promise<T>,
): Promise<T> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  try {
    return await use(`${scheme}://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

export const withServer = <T>(handle: Handler, use: (origin: string) => Promise<T>): Promise<T> =>
  listening(createServer(handle), "http", use);
