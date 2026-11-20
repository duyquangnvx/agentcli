import { type ChildProcess, execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { Clock } from "@duyquangnvx/agentcli";

export const RUN_TIMEOUT_MS = 600_000;
const VERSION_TIMEOUT_MS = 10_000;
const STDERR_TAIL_CHARS = 2_000;

export const claudeArgs = (model: string, prompt: string): string[] => [
  "-p",
  "--verbose",
  "--output-format",
  "stream-json",
  "--model",
  model,
  "--tools",
  "Bash,Read",
  "--allowedTools",
  "Bash,Read",
  "--strict-mcp-config",
  "--setting-sources",
  "project",
  prompt,
];

export async function findOnPath(name: string, path: string): Promise<string | null> {
  for (const dir of path.split(delimiter).filter((d) => d !== "")) {
    const candidate = join(dir, name);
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

export interface Spawned {
  readonly lines: readonly string[];
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stderr: string;
}

export interface SpawnOptions {
  readonly claude: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

const isGone = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

// Claude Code's tool calls are its children, so the whole process group is killed, not only claude.
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

export function spawnClaude(options: SpawnOptions): Promise<Spawned> {
  const child = spawn(options.claude, options.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const lines: string[] = [];
  let stderr = "";
  let timedOut = false;
  const timer = new AbortController();
  createInterface({ input: child.stdout }).on("line", (line) => lines.push(line));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-STDERR_TAIL_CHARS);
  });
  const stop = () => killGroup(child);
  options.signal.addEventListener("abort", stop, { once: true });
  if (options.signal.aborted) stop();
  void options.clock.sleep(RUN_TIMEOUT_MS, timer.signal).then(() => {
    if (timer.signal.aborted) return;
    timedOut = true;
    stop();
  });
  return new Promise((resolve) => {
    let settled = false;
    const settle = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      timer.abort();
      options.signal.removeEventListener("abort", stop);
      killGroup(child);
      resolve({ lines, exitCode, timedOut, stderr });
    };
    child.on("error", (error) => {
      stderr = `${stderr}${error.message}`;
      settle(null);
    });
    child.on("close", settle);
  });
}

export function versionOf(
  claude: string,
  env: Readonly<Record<string, string>>,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(claude, ["--version"], { env, timeout: VERSION_TIMEOUT_MS }, (error, stdout) => {
      resolve(error ? null : (stdout.trim().split(/\s+/)[0] ?? null));
    });
  });
}
