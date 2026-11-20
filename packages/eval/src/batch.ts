import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Clock } from "@duyquangnvx/agentcli";
import { claudeArgs, type Spawned, spawnClaude } from "./claude.ts";
import { installSkill, type SkillSource } from "./skill.ts";
import { initProblemOfLine, readStream, type Trace } from "./stream.ts";
import { loadFixture, type Task, writeFixture } from "./tasks.ts";
import { NO_TOKENS, type Tokens } from "./tokens.ts";

export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const RUN_FOLDER_PREFIX = "agentcli-eval-";
export const CHECKOUT_EXAMPLE = fileURLToPath(
  new URL("../../../examples/todo/todo.ts", import.meta.url),
);

export const MODES = ["with-skill", "without-skill"] as const;
export type Mode = (typeof MODES)[number];
export const WITH_SKILL: Mode = "with-skill";
export const WITHOUT_SKILL: Mode = "without-skill";

export const modesOf = (skill: boolean, modes: readonly Mode[]): Mode[] =>
  modes.filter((mode) => mode === WITHOUT_SKILL || skill);

export interface RunSpec {
  readonly task: Task;
  readonly ref: string;
  readonly example: string;
  readonly mode: Mode;
  /** The checked Skill a with-skill run installs; null without it. */
  readonly skill: SkillSource | null;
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
  /** What the task's observation recorded from the run's `todo` calls; null for a task without one. */
  readonly recorded: Recorded | null;
}

export interface Recorded {
  readonly label: string;
  readonly value: boolean | null;
}

export interface RunContext {
  readonly claude: string;
  /** The folder each run's folder is made in, already checked to have no Claude Code settings above it. */
  readonly tempBase: string;
  readonly model: string;
  readonly token: string;
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

const shellQuoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const todoShim = (example: string): string =>
  `#!/bin/sh\nexec ${shellQuoted(process.execPath)} --conditions=source ${shellQuoted(example)} "$@"\n`;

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

function recordedOf(task: Task, trace: Trace | undefined): Recorded | null {
  if (task.observation === undefined) return null;
  return {
    label: task.observation.label,
    value: trace === undefined ? null : task.observation.observe(trace.calls),
  };
}

export interface RunFolder {
  /** The working directory, where a with-skill run's Skill goes. */
  readonly work: string;
  readonly home: string;
  /** First on the run's PATH. */
  readonly bin: string;
  readonly store: string;
}

/** Makes a run's folder in `tempBase`, hands it to `use`, and removes it afterwards, whatever happened. */
export async function inRunFolder<T>(
  tempBase: string,
  use: (folder: RunFolder) => Promise<T>,
): Promise<T> {
  const root = await realpath(await mkdtemp(join(tempBase, RUN_FOLDER_PREFIX)));
  try {
    const folder = {
      work: join(root, "work"),
      home: join(root, "home"),
      bin: join(root, "bin"),
      store: join(root, "store", "todos.json"),
    };
    await Promise.all([
      mkdir(folder.work),
      mkdir(folder.home),
      mkdir(folder.bin),
      mkdir(join(root, "store")),
    ]);
    return await use(folder);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export const runPath = (folder: RunFolder): string => `${folder.bin}:${SYSTEM_PATH}`;

export function runOne(spec: RunSpec, context: RunContext): Promise<RunRecord> {
  return inRunFolder(context.tempBase, async (folder) => {
    const { work, home, bin, store } = folder;
    await writeFixture(spec.task, store);
    await writeFile(join(bin, "todo"), todoShim(spec.example), { mode: 0o755 });
    if (spec.skill !== null) await installSkill(spec.skill, work);
    const record = (outcome: Outcome, trace?: Trace): RunRecord => ({
      task: spec.task.id,
      ref: spec.ref,
      mode: spec.mode,
      repeat: spec.repeat,
      outcome,
      bash: trace?.bash ?? 0,
      read: trace?.read ?? 0,
      tokens: trace?.tokens ?? NO_TOKENS,
      version: trace?.version ?? null,
      recorded: recordedOf(spec.task, trace),
    });
    if (context.signal.aborted) return record({ kind: "error", reason: "cancelled" });
    const spawned = await spawnClaude({
      claude: context.claude,
      args: claudeArgs(context.model, spec.task.prompt),
      cwd: work,
      env: {
        PATH: runPath(folder),
        HOME: home,
        TODO_FILE: store,
        CLAUDE_CODE_OAUTH_TOKEN: context.token,
      },
      clock: context.clock,
      signal: context.signal,
      watch: initProblemOfLine(spec.mode),
    });
    const trace = readStream(spawned.lines, spec.mode);
    return record(await outcomeOf(spec.task, spawned, trace, store), trace);
  });
}

async function outcomeOf(
  task: Task,
  spawned: Spawned,
  trace: Trace,
  store: string,
): Promise<Outcome> {
  if (spawned.stopped === "timeout") return { kind: "failed", reason: "timeout" };
  if (spawned.stopped !== null) return { kind: "error", reason: spawned.stopped };
  if (trace.rateLimited) return { kind: "error", reason: "rate-limit" };
  if (trace.apiError !== null) return { kind: "error", reason: `api-error:${trace.apiError}` };
  if (trace.initProblem !== null) return { kind: "error", reason: trace.initProblem };
  if (!trace.finished) return { kind: "error", reason: "no-result" };
  if (trace.resultError) return { kind: "error", reason: "result-error" };
  const verdict = task.score({
    start: await loadFixture(task),
    store: await readStore(store),
    answer: trace.answer,
  });
  return verdict.passed ? { kind: "passed" } : { kind: "failed", reason: verdict.reason };
}

/**
 * Runs `work` on every item, at most `limit` at once, keeping the items' order. Once `signal` aborts no item
 * starts; when one `work` throws, the others are aborted and awaited, then the error is rethrown.
 */
export async function inPool<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  work: (item: T, signal: AbortSignal) => Promise<R>,
): Promise<R[]> {
  const failed = new AbortController();
  const stop = AbortSignal.any([signal, failed.signal]);
  const results: R[] = new Array(items.length);
  const queue = [...items.entries()];
  const errors: unknown[] = [];
  const worker = async () => {
    for (let entry = queue.shift(); entry !== undefined && !stop.aborted; entry = queue.shift()) {
      const [index, item] = entry;
      try {
        results[index] = await work(item, stop);
      } catch (error) {
        errors.push(error);
        failed.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (errors.length > 0) throw errors[0];
  return results;
}
