import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { withCleanup } from "./cleanup.ts";

export const READY_SOCKET_VARIABLE = "AGENTCLI_READY_SOCKET";
const READY_BYTE = 0x0a;
const FOLDER_PREFIX = "agentcli-";
const SOCKET_NAME = "r";
const MKDTEMP_SUFFIX_BYTES = 6;
const MACOS_SUN_PATH_BYTES = 104;
const SHORT_TMPDIR = "/tmp";

export interface ReadySocket {
  readonly path: string;
  readonly onReady: (listener: () => void) => void;
  readonly close: () => Promise<void>;
}

const fits = (base: string): boolean =>
  Buffer.byteLength(
    join(base, `${FOLDER_PREFIX}${"x".repeat(MKDTEMP_SUFFIX_BYTES)}`, SOCKET_NAME),
  ) < MACOS_SUN_PATH_BYTES;

export async function listenForReady(): Promise<ReadySocket> {
  const temporary = resolve(tmpdir());
  const base = fits(temporary) ? temporary : SHORT_TMPDIR;
  const dir = await mkdtemp(join(base, FOLDER_PREFIX));
  const path = join(dir, SOCKET_NAME);
  const connections = new Set<Socket>();
  let ready = false;
  let listeners: (() => void)[] = [];
  const server = createServer((socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk: Buffer) => {
      socket.destroy();
      if (ready || chunk[0] !== READY_BYTE) return;
      ready = true;
      for (const listener of listeners) listener();
      listeners = [];
    });
  });
  const removeDir = () => rm(dir, { recursive: true, force: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await withCleanup(async () => {
      throw new Error(`Cannot listen for readiness on ${path}.`, { cause: error });
    }, removeDir);
  }
  return {
    path,
    onReady: (listener) => {
      if (ready) listener();
      else listeners.push(listener);
    },
    close: () =>
      withCleanup(async () => {
        for (const socket of connections) socket.destroy();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }, removeDir),
  };
}
