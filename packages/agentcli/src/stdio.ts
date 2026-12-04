import { Socket } from "node:net";

import { errnoOf } from "./internal/guards.ts";

const IS_WINDOWS = process.platform === "win32";
const SYNC_WRITES = ["_write", "_writev"] as const;
const CLOSED_BY_READER: ReadonlySet<string> = new Set(IS_WINDOWS ? ["EPIPE", "EAGAIN"] : ["EPIPE"]);

interface BlockingHandle {
  setBlocking(blocking: boolean): number;
}

const isBlockingHandle = (handle: unknown): handle is BlockingHandle =>
  typeof handle === "object" &&
  handle !== null &&
  "setBlocking" in handle &&
  typeof handle.setBlocking === "function";

const guarded = new WeakSet<NodeJS.WriteStream>();

/** Readies stdout or stderr for a call: a pipe its reader stops reading or closes cannot hold the call or change its exit code. */
export function guardOutput(stream: NodeJS.WriteStream): void {
  if (guarded.has(stream)) return;
  guarded.add(stream);
  if (IS_WINDOWS) writeAsynchronously(stream);
  stream.on("error", (error) => {
    if (!CLOSED_BY_READER.has(errnoOf(error) ?? "")) throw error;
  });
}

// Node writes to a stdout or stderr pipe synchronously on Windows (https://nodejs.org/api/process.html#a-note-on-process-io), so a full pipe blocks the flush grace; this restores the asynchronous writes of every other platform, see ADR 0020.
function writeAsynchronously(stream: NodeJS.WriteStream): void {
  if (!(stream instanceof Socket)) return;
  const handle: unknown = Reflect.get(stream, "_handle");
  const madeSync = SYNC_WRITES.every(
    (key) => Object.hasOwn(stream, key) && typeof Reflect.get(Socket.prototype, key) === "function",
  );
  if (!madeSync || !isBlockingHandle(handle) || handle.setBlocking(false) !== 0) return;
  for (const key of SYNC_WRITES) Reflect.deleteProperty(stream, key);
}
