import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { constants as fsConstants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { constants } from "node:os";
import { resolve } from "node:path";
import { Readable, type Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import { withCleanup } from "./cleanup.ts";
import { listenForReady, READY_SOCKET_VARIABLE, type ReadySocket } from "./ready-socket.ts";

export const CALL_DEADLINE_MS = 10_000;
const KILL_GRACE_MS = 5_000;
export const OUTPUT_LIMIT_BYTES: number = 4 * 1024 * 1024;
const SETTLE_AFTER_KILL_MS = 2_000;
const GROUP_POLL_MS = 25;
const SIGNAL_EXIT_BASE = 128;
const ZOMBIE_STATE = "Z";
const SHELL = "/bin/sh";
const PS = "/bin/ps";
const ENV = "/usr/bin/env";
const GATED_EXEC = 'read gate; exec "$@" </dev/null';
const MERGED_EXEC = 'exec "$@" 2>&1';
const SHELL_EXPORTS = ["PWD", "OLDPWD", "SHLVL"];

export type Stream = "stdout" | "stderr";

type Condition = "stdin-open" | "stdout-closed" | "stderr-closed" | "merged";

export interface CallOptions {
  readonly condition?: Condition;
  readonly deadlineMs?: number;
  /** Sends SIGTERM to the call's process group this long after its readiness signal, a first byte `\n` on a connection to the socket `AGENTCLI_READY_SOCKET` names, unless its process has exited or the group is gone; never when it does not signal ready. With it, `deadlineMs` counts from the readiness signal once it arrives. */
  readonly sigtermAfterMs?: number;
  /** Once SIGTERM is sent, replaces `deadlineMs`: the group gets SIGKILL this long after the signal. */
  readonly killAfterSigtermMs?: number;
}

export type Call =
  | {
      readonly kind: "exited";
      readonly argv: readonly string[];
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
      /** The signal that ended the process, whose `exitCode` is then 128 plus its number; absent when it exited on its own. */
      readonly signal?: NodeJS.Signals;
      /** From the readiness signal on `AGENTCLI_READY_SOCKET` until the process exited, on a monotonic clock; absent when it never signalled ready. */
      readonly readyMs?: number;
      /** From SIGTERM until the process exited; absent when no SIGTERM was sent. */
      readonly afterSigtermMs?: number;
    }
  | {
      readonly kind: "killed";
      readonly argv: readonly string[];
      readonly signalledReady: boolean;
      readonly sigtermSent: boolean;
      readonly exitCode?: number;
    }
  | { readonly kind: "overflowed"; readonly argv: readonly string[]; readonly stream: Stream };

export type Exited = Extract<Call, { kind: "exited" }>;
export type Killed = Extract<Call, { kind: "killed" }>;

export interface Spawner {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

interface Captured {
  readonly text: () => string;
  readonly overflowed: Promise<Stream>;
}

function capture(stream: Readable, name: Stream): Captured {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const overflowed = new Promise<Stream>((resolve) => {
    stream.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > OUTPUT_LIMIT_BYTES) resolve(name);
      else chunks.push(chunk);
    });
  });
  return { text: () => Buffer.concat(chunks).toString("utf8"), overflowed };
}

interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly at: number;
}

type Ending =
  | { readonly kind: "closed" }
  | { readonly kind: "deadline" }
  | { readonly kind: "deadline-after-sigterm" }
  | { readonly kind: "overflowed"; readonly stream: Stream };

export async function call(
  spawner: Spawner,
  argv: readonly string[],
  {
    condition,
    deadlineMs = CALL_DEADLINE_MS,
    sigtermAfterMs,
    killAfterSigtermMs = KILL_GRACE_MS,
  }: CallOptions = {},
): Promise<Call> {
  const readySocket = await listenForReady();
  return withCleanup(
    () =>
      callListening(spawner, argv, readySocket, {
        condition,
        deadlineMs,
        sigtermAfterMs,
        killAfterSigtermMs,
      }),
    readySocket.close,
  );
}

async function callListening(
  spawner: Spawner,
  argv: readonly string[],
  readySocket: ReadySocket,
  {
    condition,
    deadlineMs,
    sigtermAfterMs,
    killAfterSigtermMs,
  }: Required<Pick<CallOptions, "deadlineMs" | "killAfterSigtermMs">> & CallOptions,
): Promise<Call> {
  const [file = "", ...args] = spawner.command;
  const cannotRun = (error: unknown): Error =>
    new Error(`Cannot run ${[...spawner.command, ...argv].join(" ")}: ${String(error)}`, {
      cause: error,
    });
  const closes = condition === "stdout-closed" || condition === "stderr-closed";
  const start = () => {
    const options = {
      cwd: spawner.cwd,
      env: { ...spawner.env, [READY_SOCKET_VARIABLE]: readySocket.path },
      detached: true,
    };
    const throughShell = (script: string) => {
      const given = SHELL_EXPORTS.filter((name) => Object.hasOwn(spawner.env, name));
      const unset = SHELL_EXPORTS.filter((name) => !given.includes(name)).flatMap((name) => [
        "-u",
        name,
      ]);
      const restored = given.map((name) => `${name}=${spawner.env[name]}`);
      return ["-c", script, "sh", ENV, ...unset, ...restored, file, ...args, ...argv];
    };
    if (closes) {
      return spawn(SHELL, throughShell(GATED_EXEC), {
        ...options,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }
    if (condition === "merged") {
      return spawn(SHELL, throughShell(MERGED_EXEC), {
        ...options,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    return condition === "stdin-open"
      ? spawn(file, [...args, ...argv], { ...options, stdio: ["pipe", "pipe", "pipe"] })
      : spawn(file, [...args, ...argv], { ...options, stdio: ["ignore", "pipe", "pipe"] });
  };
  let child: ReturnType<typeof start>;
  try {
    child = start();
  } catch (error) {
    throw cannotRun(error);
  }
  const group = child.pid;
  if (group === undefined) {
    const emitted: readonly unknown[] = await once(child, "error");
    const [error] = emitted;
    throw cannotRun(error);
  }
  const pipes = pipesOf(child, file);
  if (condition === "stdout-closed") pipes.stdout.destroy();
  if (condition === "stderr-closed") pipes.stderr.destroy();
  if (closes) pipes.stdin?.destroy();
  const stdout = capture(pipes.stdout, "stdout");
  const stderr = capture(pipes.stderr, "stderr");
  let readyAt: number | undefined;
  let exit: Exit | undefined;
  child.on("exit", (code, signal) => {
    exit = { code, signal, at: performance.now() };
  });
  let closed = false;
  const closing = new Promise<Ending>((resolve) => {
    child.on("close", () => {
      closed = true;
      resolve({ kind: "closed" });
    });
  });
  let timedOut: (ending: Ending) => void = () => undefined;
  const timeout = new Promise<Ending>((resolve) => {
    timedOut = resolve;
  });
  let timer = setTimeout(() => timedOut({ kind: "deadline" }), deadlineMs);
  const sigterm = sigtermLater(
    group,
    sigtermAfterMs,
    () => exit !== undefined,
    () => {
      clearTimeout(timer);
      timer = setTimeout(() => timedOut({ kind: "deadline-after-sigterm" }), killAfterSigtermMs);
    },
  );
  let settling = false;
  readySocket.onReady(() => {
    if (settling) return;
    readyAt = performance.now();
    if (sigtermAfterMs !== undefined) {
      clearTimeout(timer);
      timer = setTimeout(() => timedOut({ kind: "deadline" }), deadlineMs);
    }
    sigterm.start();
  });
  const ending = await Promise.race([
    closing,
    timeout,
    Promise.race([stdout.overflowed, stderr.overflowed]).then((stream): Ending => ({
      kind: "overflowed",
      stream,
    })),
  ]).finally(() => {
    settling = true;
    clearTimeout(timer);
    sigterm.cancel();
  });
  const gone = async (budgetMs: number) => closed && !(await groupAlive(group, budgetMs));
  try {
    switch (ending.kind) {
      case "closed": {
        await stopGroup(group, gone);
        // A ChildProcess emits `exit` before `close`.
        if (exit === undefined) throw new Error(`${file} closed its pipes before it exited.`);
        return exited(argv, exit, stdout.text(), stderr.text(), readyAt, sigterm.sentAt());
      }
      case "deadline":
        signalGroup(group, "SIGTERM");
        if (!(await until(gone, KILL_GRACE_MS))) await stopGroup(group, gone);
        return killed(argv, readyAt, sigterm.sentAt(), exit);
      case "deadline-after-sigterm":
        await stopGroup(group, gone);
        return killed(argv, readyAt, sigterm.sentAt(), exit);
      case "overflowed":
        await stopGroup(group, gone);
        return { kind: "overflowed", argv, stream: ending.stream };
    }
  } catch (error) {
    signalGroup(group, "SIGKILL");
    throw error;
  } finally {
    release(pipes.stdin, pipes.stdout, pipes.stderr);
  }
}

interface Pipes {
  readonly stdin: Writable | null;
  readonly stdout: Readable;
  readonly stderr: Readable;
}

function pipesOf(child: ChildProcess, file: string): Pipes {
  const [stdin, stdout, stderr] = child.stdio;
  if (!(stdout instanceof Readable && stderr instanceof Readable)) {
    throw new Error(`${file} was spawned without pipes at fds 1 and 2.`);
  }
  return { stdin, stdout, stderr };
}

function killed(
  argv: readonly string[],
  readyAt: number | undefined,
  sigtermAt: number | undefined,
  exit: Exit | undefined,
): Killed {
  return {
    kind: "killed",
    argv,
    signalledReady: readyAt !== undefined,
    sigtermSent: sigtermAt !== undefined,
    ...(exit === undefined ? {} : { exitCode: exitCodeOf(exit) }),
  };
}

const exitCodeOf = ({ code, signal }: Exit): number =>
  code ?? SIGNAL_EXIT_BASE + signalNumber(signal);

function exited(
  argv: readonly string[],
  { code, signal, at }: Exit,
  stdout: string,
  stderr: string,
  readyAt: number | undefined,
  sigtermAt: number | undefined,
): Exited {
  return {
    kind: "exited",
    argv,
    exitCode: exitCodeOf({ code, signal, at }),
    stdout,
    stderr,
    ...(signal === null ? {} : { signal }),
    // Node can emit `exit` before the readiness byte's `data`, though the child wrote the byte first.
    ...(readyAt === undefined ? {} : { readyMs: Math.max(0, at - readyAt) }),
    ...(sigtermAt === undefined ? {} : { afterSigtermMs: at - sigtermAt }),
  };
}

interface SigtermTimer {
  readonly start: () => void;
  readonly cancel: () => void;
  /** When SIGTERM reached the group; undefined while none did. */
  readonly sentAt: () => number | undefined;
}

function sigtermLater(
  group: number,
  afterMs: number | undefined,
  hasExited: () => boolean,
  onSent: () => void,
): SigtermTimer {
  let sentAt: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let cancelled = false;
  const start = () => {
    if (afterMs === undefined || cancelled) return;
    timer = setTimeout(() => {
      if (hasExited()) return;
      const at = performance.now();
      if (!signalGroup(group, "SIGTERM")) return;
      sentAt = at;
      onSent();
    }, afterMs);
  };
  const cancel = () => {
    cancelled = true;
    clearTimeout(timer);
  };
  return { start, cancel, sentAt: () => sentAt };
}

const PATH_SEPARATOR = ":";

export async function resolveExecutable(
  file: string,
  path: string | undefined,
  cwd: string,
): Promise<string> {
  if (file.includes("/")) return resolve(cwd, file);
  for (const dir of path?.split(PATH_SEPARATOR) ?? []) {
    const candidate = resolve(cwd, dir, file);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return file;
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK);
    return (await stat(path)).isFile();
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "EACCES" || codeOf(error) === "ENOTDIR") {
      return false;
    }
    throw error;
  }
}

async function stopGroup(group: number, gone: Probe): Promise<void> {
  signalGroup(group, "SIGKILL");
  await until(gone, SETTLE_AFTER_KILL_MS);
}

type Probe = (budgetMs: number) => Promise<boolean>;

function release(...streams: readonly (Readable | Writable | null)[]): void {
  for (const stream of streams) stream?.destroy();
}

async function until(done: Probe, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (let left = ms; left > 0; left = end - Date.now()) {
    if (await done(left)) return true;
    await sleep(Math.min(GROUP_POLL_MS, Math.max(end - Date.now(), 0)));
  }
  return false;
}

const signalNumber = (signal: NodeJS.Signals | null): number =>
  signal === null ? 0 : constants.signals[signal];

const codeOf = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;

/** Whether the group still existed to take the signal. */
function signalGroup(group: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-group, signal);
    return true;
  } catch (error) {
    if (codeOf(error) !== "ESRCH") throw error;
    return false;
  }
}

const execFileAsync = promisify(execFile);

/** A group of zombies only is gone: they cannot run, and their parent may never reap them. */
async function groupAlive(group: number, budgetMs: number): Promise<boolean> {
  try {
    process.kill(-group, 0);
  } catch (error) {
    if (codeOf(error) === "ESRCH") return false;
    if (codeOf(error) !== "EPERM") throw error;
  }
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(PS, ["-A", "-o", "pgid=,stat="], { timeout: budgetMs }));
  } catch (error) {
    if (error instanceof Error && "killed" in error && error.killed === true) return true;
    throw error;
  }
  return stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .some(([pgid, stat]) => Number(pgid) === group && !stat?.startsWith(ZOMBIE_STATE));
}
