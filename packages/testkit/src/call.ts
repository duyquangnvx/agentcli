import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { constants as fsConstants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { constants } from "node:os";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export const CALL_DEADLINE_MS = 10_000;
export const KILL_GRACE_MS = 5_000;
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

export type Condition = "stdin-open" | "stdout-closed" | "stderr-closed" | "merged";

export interface CallOptions {
  readonly condition?: Condition;
  readonly deadlineMs?: number;
  /** Sends SIGTERM to the call's process group this long after the start, unless it has ended. */
  readonly sigtermAfterMs?: number;
}

export type Call =
  | {
      readonly kind: "exited";
      readonly argv: readonly string[];
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
      /** From the start until the call ended. */
      readonly ms: number;
      /** From SIGTERM until the call ended; absent when no SIGTERM was sent. */
      readonly afterSigtermMs?: number;
    }
  | { readonly kind: "killed"; readonly argv: readonly string[] }
  | { readonly kind: "overflowed"; readonly argv: readonly string[]; readonly stream: Stream };

export type Exited = Extract<Call, { kind: "exited" }>;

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

type Ending =
  | {
      readonly kind: "closed";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }
  | { readonly kind: "deadline" }
  | { readonly kind: "overflowed"; readonly stream: Stream };

export async function call(
  spawner: Spawner,
  argv: readonly string[],
  { condition, deadlineMs = CALL_DEADLINE_MS, sigtermAfterMs }: CallOptions = {},
): Promise<Call> {
  const [file = "", ...args] = spawner.command;
  const cannotRun = (error: unknown): Error =>
    new Error(`Cannot run ${[...spawner.command, ...argv].join(" ")}: ${String(error)}`, {
      cause: error,
    });
  const closes = condition === "stdout-closed" || condition === "stderr-closed";
  const start = () => {
    const options = { cwd: spawner.cwd, env: spawner.env, detached: true };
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
    const [error]: unknown[] = await once(child, "error");
    throw cannotRun(error);
  }
  if (condition === "stdout-closed") child.stdout.destroy();
  if (condition === "stderr-closed") child.stderr.destroy();
  if (closes) child.stdin?.destroy();
  const stdout = capture(child.stdout, "stdout");
  const stderr = capture(child.stderr, "stderr");
  let closed = false;
  const closing = new Promise<Ending>((resolve) => {
    child.on("close", (code, signal) => {
      closed = true;
      resolve({ kind: "closed", code, signal });
    });
  });
  const startedAt = Date.now();
  let sigtermAt: number | undefined;
  const sigterm =
    sigtermAfterMs === undefined
      ? undefined
      : setTimeout(() => {
          if (closed) return;
          sigtermAt = Date.now();
          signalGroup(group, "SIGTERM");
        }, sigtermAfterMs);
  const deadline = new AbortController();
  const ending = await Promise.race([
    closing,
    sleep(deadlineMs, { kind: "deadline" } as const, { signal: deadline.signal }),
    Promise.race([stdout.overflowed, stderr.overflowed]).then(
      (stream): Ending => ({ kind: "overflowed", stream }),
    ),
  ]).finally(() => {
    deadline.abort();
    clearTimeout(sigterm);
  });
  const endedAt = Date.now();
  const gone = async (budgetMs: number) => closed && !(await groupAlive(group, budgetMs));
  try {
    switch (ending.kind) {
      case "closed":
        await stopGroup(group, gone);
        return {
          kind: "exited",
          argv,
          exitCode: ending.code ?? SIGNAL_EXIT_BASE + signalNumber(ending.signal),
          stdout: stdout.text(),
          stderr: stderr.text(),
          ms: endedAt - startedAt,
          ...(sigtermAt === undefined ? {} : { afterSigtermMs: endedAt - sigtermAt }),
        };
      case "deadline":
        signalGroup(group, "SIGTERM");
        if (!(await until(gone, KILL_GRACE_MS))) await stopGroup(group, gone);
        return { kind: "killed", argv };
      case "overflowed":
        await stopGroup(group, gone);
        return { kind: "overflowed", argv, stream: ending.stream };
    }
  } catch (error) {
    signalGroup(group, "SIGKILL");
    throw error;
  } finally {
    release(child.stdin, child.stdout, child.stderr);
  }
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

function signalGroup(group: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-group, signal);
  } catch (error) {
    if (codeOf(error) !== "ESRCH") throw error;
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
