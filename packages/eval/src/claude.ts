import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

import type { Clock } from "@duyquangnvx/agentcli";

import type { InitProblem } from "./stream.ts";

const RUN_TIMEOUT_MS = 600_000;
export const DEFAULT_MODEL = "claude-opus-5-5";
// Skill descriptions reach the model only through the Skill tool, so both modes get it and differ only in the Skill installed.
const AGENT_TOOLS = "Bash,Read,Skill";
const KILL_GRACE_MS = 500;
const TREE_READ_MS = 250;
const VERSION_TIMEOUT_MS = 10_000;
// By absolute path, so a run's PATH or the caller's cannot swap it.
const PS = "/bin/ps";
const FIRST_USER_PID = 2;

const execFileAsync = promisify(execFile);

export const claudeArgs = (model: string, prompt: string): string[] => [
  "-p",
  "--verbose",
  "--output-format",
  "stream-json",
  "--model",
  model,
  "--tools",
  AGENT_TOOLS,
  "--allowedTools",
  AGENT_TOOLS,
  "--strict-mcp-config",
  "--setting-sources",
  "project",
  prompt,
];

export async function findOnPath(name: string, path: string): Promise<string | null> {
  for (const dir of path.split(delimiter).filter((d) => d !== "")) {
    const candidate = resolve(dir, name);
    const isFile = await stat(candidate).then(
      (s) => s.isFile(),
      () => false,
    );
    if (!isFile) continue;
    const executable = await access(candidate, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (executable) return candidate;
  }
  return null;
}

interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
}

const timedOut = (error: unknown): boolean =>
  error instanceof Error && "killed" in error && error.killed === true;

async function processTable(): Promise<ProcessRow[] | null> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(PS, ["-A", "-o", "pid=,ppid=,pgid="], {
      timeout: TREE_READ_MS,
    }));
  } catch (error) {
    if (timedOut(error)) return null;
    throw error;
  }
  return stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .flatMap(([pid, ppid, pgid]) =>
      pid !== undefined && ppid !== undefined && pgid !== undefined && !Number.isNaN(pgid)
        ? [{ pid, ppid, pgid }]
        : [],
    );
}

function descendants(root: number, rows: readonly ProcessRow[]): ProcessRow[] {
  const children = rows.filter((row) => row.ppid === root);
  return children.flatMap((child) => [child, ...descendants(child.pid, rows)]);
}

const isGone = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

function signal(target: number, name: NodeJS.Signals): void {
  try {
    process.kill(target, name);
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Claude Code's Bash tool starts each command detached, in a group of its own, so killing claude's group misses
 * them: every group in claude's process tree is signalled, read before anything is killed. SIGKILL follows SIGTERM
 * KILL_GRACE_MS after the call starts; when `ps` is slower than TREE_READ_MS only `root`'s own group is signalled.
 */
export async function killTree(root: number): Promise<void> {
  const startedAt = performance.now();
  const rows = (await processTable()) ?? [];
  const own = rows.find((row) => row.pid === process.pid)?.pgid;
  const tree = descendants(root, rows);
  const groups = [...new Set([root, ...tree.map((row) => row.pgid)])].filter(
    (group) => group !== own && group >= FIRST_USER_PID,
  );
  const pids = tree.map((row) => row.pid);
  const send = (name: NodeJS.Signals) => {
    for (const group of groups) signal(-group, name);
    for (const pid of pids) signal(pid, name);
  };
  send("SIGTERM");
  await sleep(Math.max(0, KILL_GRACE_MS - (performance.now() - startedAt)));
  send("SIGKILL");
}

export type StopReason = "timeout" | "cancelled" | InitProblem;

export interface Spawned {
  readonly lines: readonly string[];
  readonly exitCode: number | null;
  /** The signal that ended the process, or null when it exited. */
  readonly signal: NodeJS.Signals | null;
  /** Why the harness stopped the run, or null when it ended by itself. */
  readonly stopped: StopReason | null;
}

export interface SpawnOptions {
  readonly claude: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly clock: Clock;
  readonly signal: AbortSignal;
  /** Read for each stdout line as it arrives; a reason it returns stops the run at once. */
  readonly watch: (line: string) => InitProblem | null;
}

/**
 * Spawns claude and resolves once it ended. A stopped run resolves as soon as its kill is done and claude exited,
 * its output pipes destroyed, so a process the kill could not reach that holds them open cannot hold the run.
 */
export function spawnClaude(options: SpawnOptions): Promise<Spawned> {
  const child = spawn(options.claude, options.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  return new Promise((resolve, reject) => {
    const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolveExit) =>
      child.once("exit", (code, endedBy) => resolveExit([code, endedBy])),
    );
    const lines: string[] = [];
    let stopped: StopReason | null = null;
    let killing: Promise<void> | null = null;
    let settled = false;
    const timer = new AbortController();
    const settle = (exitCode: number | null, endedBy: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      timer.abort();
      options.signal.removeEventListener("abort", cancel);
      const pid = child.pid;
      if (killing === null && pid !== undefined) signal(-pid, "SIGKILL");
      (killing ?? Promise.resolve()).then(
        () => resolve({ lines, exitCode, signal: endedBy, stopped }),
        reject,
      );
    };
    const stop = (reason: StopReason) => {
      if (stopped !== null || child.pid === undefined) return;
      stopped = reason;
      const kill = killTree(child.pid);
      killing = kill;
      kill
        .then(() => exited)
        .then(([exitCode, endedBy]) => {
          child.stdout.destroy();
          child.stderr.destroy();
          settle(exitCode, endedBy);
        }, reject);
    };
    createInterface({ input: child.stdout }).on("line", (line) => {
      lines.push(line);
      const reason = options.watch(line);
      if (reason !== null) stop(reason);
    });
    child.stderr.resume();
    const cancel = () => stop("cancelled");
    options.signal.addEventListener("abort", cancel, { once: true });
    if (options.signal.aborted) cancel();
    void options.clock.sleep(RUN_TIMEOUT_MS, timer.signal).then(() => {
      if (!timer.signal.aborted) stop("timeout");
    });
    child.on("error", () => settle(null, null));
    child.on("close", settle);
  });
}

export function versionOf(
  claude: string,
  env: Readonly<Record<string, string>>,
): Promise<string | null> {
  return new Promise((done) => {
    execFile(claude, ["--version"], { env, timeout: VERSION_TIMEOUT_MS }, (error, stdout) => {
      done(error ? null : (stdout.trim().split(/\s+/)[0] ?? null));
    });
  });
}
