import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Clock } from "@duyquangnvx/agentcli";
import { claudeArgs, type Spawned, spawnClaude } from "./claude.ts";
import { readStream, type Trace } from "./stream.ts";
import { fixturePath, loadFixture, type Task } from "./tasks.ts";
import type { Tokens } from "./tokens.ts";

export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const RUN_FOLDER_PREFIX = "agentcli-eval-";
const EXAMPLE_CLI = fileURLToPath(new URL("../../../examples/todo/todo.ts", import.meta.url));

export type Mode = "without-skill";

export interface RunSpec {
  readonly task: Task;
  readonly ref: string;
  readonly mode: Mode;
  readonly repeat: number;
}

export type Outcome =
  | { readonly kind: "passed" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "error"; readonly reason: string };

export interface RunRecord {
  readonly task: number;
  readonly ref: string;
  readonly mode: Mode;
  readonly repeat: number;
  readonly outcome: Outcome;
  readonly bash: number;
  readonly read: number;
  readonly tokens: Tokens;
  readonly version: string | null;
}

export interface RunContext {
  readonly claude: string;
  readonly model: string;
  readonly token: string;
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

const shellQuoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const todoShim = (): string =>
  `#!/bin/sh\nexec ${shellQuoted(process.execPath)} --conditions=source ${shellQuoted(EXAMPLE_CLI)} "$@"\n`;

async function readStore(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function runOne(spec: RunSpec, context: RunContext): Promise<RunRecord> {
  const root = await realpath(await mkdtemp(join(tmpdir(), RUN_FOLDER_PREFIX)));
  try {
    const work = join(root, "work");
    const bin = join(root, "bin");
    const store = join(root, "store", "todos.json");
    await Promise.all([mkdir(work), mkdir(bin), mkdir(join(root, "store"))]);
    await copyFile(fixturePath(spec.task), store);
    await writeFile(join(bin, "todo"), todoShim(), { mode: 0o755 });
    const spawned = await spawnClaude({
      claude: context.claude,
      args: claudeArgs(context.model, spec.task.prompt),
      cwd: work,
      env: {
        PATH: `${bin}:${SYSTEM_PATH}`,
        HOME: work,
        TODO_FILE: store,
        CLAUDE_CODE_OAUTH_TOKEN: context.token,
      },
      clock: context.clock,
      signal: context.signal,
    });
    const trace = readStream(spawned.lines);
    const outcome = await outcomeOf(spec.task, spawned, trace, store);
    return {
      task: spec.task.id,
      ref: spec.ref,
      mode: spec.mode,
      repeat: spec.repeat,
      outcome,
      bash: trace.bash,
      read: trace.read,
      tokens: trace.tokens,
      version: trace.version,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function outcomeOf(
  task: Task,
  spawned: Spawned,
  trace: Trace,
  store: string,
): Promise<Outcome> {
  if (spawned.timedOut) return { kind: "failed", reason: "timeout" };
  if (trace.rateLimited) return { kind: "error", reason: "rate limit" };
  if (trace.apiError !== null) return { kind: "error", reason: `API error: ${trace.apiError}` };
  if (trace.initProblem !== null) return { kind: "error", reason: trace.initProblem };
  if (!trace.finished) {
    const tail = spawned.stderr.trim().split("\n").at(-1) ?? "";
    return { kind: "error", reason: `claude exited ${spawned.exitCode} without a result: ${tail}` };
  }
  const verdict = task.score({
    start: await loadFixture(task),
    store: await readStore(store),
    answer: trace.answer,
  });
  return verdict.passed ? { kind: "passed" } : { kind: "failed", reason: verdict.reason };
}

export async function inPool<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const queue = [...items.entries()];
  const worker = async () => {
    for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
      const [index, item] = entry;
      results[index] = await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
