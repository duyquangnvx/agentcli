import { spawn } from "node:child_process";
import { constants } from "node:os";

export const CALL_DEADLINE_MS = 10_000;
export const KILL_GRACE_MS = 5_000;

export type Call =
  | {
      readonly kind: "exited";
      readonly argv: readonly string[];
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
    }
  | { readonly kind: "killed"; readonly argv: readonly string[] };

export type Exited = Extract<Call, { kind: "exited" }>;

export interface Spawner {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

export function call(spawner: Spawner, argv: readonly string[]): Promise<Call> {
  const [file = "", ...args] = spawner.command;
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args, ...argv], {
      cwd: spawner.cwd,
      env: spawner.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const group = child.pid;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    let killed = false;
    let grace: NodeJS.Timeout | undefined;
    const finish = (ended: Call): void => {
      clearTimeout(deadline);
      clearTimeout(grace);
      signalGroup(group, "SIGKILL");
      resolve(ended);
    };
    const deadline = setTimeout(() => {
      killed = true;
      signalGroup(group, "SIGTERM");
      grace = setTimeout(() => finish({ kind: "killed", argv }), KILL_GRACE_MS);
    }, CALL_DEADLINE_MS);
    child.on("error", (error) => {
      clearTimeout(deadline);
      clearTimeout(grace);
      reject(
        new Error(`Cannot run ${spawner.command.join(" ")}: ${error.message}`, { cause: error }),
      );
    });
    child.on("close", (code, signal) => {
      if (!killed) {
        finish({
          kind: "exited",
          argv,
          exitCode: code ?? SIGNAL_EXIT_BASE + signalNumber(signal),
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
        });
      } else if (!groupAlive(group)) {
        finish({ kind: "killed", argv });
      }
    });
  });
}

const SIGNAL_EXIT_BASE = 128;

const signalNumber = (signal: NodeJS.Signals | null): number =>
  signal === null ? 0 : constants.signals[signal];

const isGone = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

function groupAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (isGone(error)) return false;
    throw error;
  }
}
