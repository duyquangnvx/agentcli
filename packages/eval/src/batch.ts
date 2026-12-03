import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Clock } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { claudeArgs, type Spawned, spawnClaude } from "./claude.ts";
import { installSkill, type SkillSource } from "./skill.ts";
import { type BashCall, initProblemOfLine, readStream, type Trace } from "./stream.ts";
import type { ShellCall, Task } from "./suite.ts";
import { NO_TOKENS, type Tokens } from "./tokens.ts";

export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const RUN_FOLDER_PREFIX = "agentcli-eval-";
export const NO_UPDATE_CHECK_ENV = { NO_UPDATE_NOTIFIER: "1" } as const;
const RESERVED_ENV: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "CLAUDE_CODE_OAUTH_TOKEN",
  ...Object.keys(NO_UPDATE_CHECK_ENV),
]);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TaskEnv = z.record(
  z
    .string()
    .regex(ENV_NAME)
    .refine((name) => !RESERVED_ENV.has(name)),
  z.string().refine((value) => !value.includes("\0")),
);
const VerdictShape = z.object({ passed: z.boolean(), reason: z.string().optional() });
const Observed = z.boolean().nullable();

type Called<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "threw" }
  | { readonly kind: "invalid" };

/**
 * Calls a suite's callback and checks what it returns. What it threw is dropped, since it may hold the Agent's
 * answer or commands; the run's reason names only which callback failed.
 */
async function called<T>(shape: z.ZodType<T>, call: () => unknown): Promise<Called<T>> {
  let value: unknown;
  try {
    value = await call();
    // oxlint-disable-next-line eslint/preserve-caught-error -- what the callback threw may hold the Agent's answer, so it is dropped
  } catch {
    return { kind: "threw" };
  }
  try {
    const parsed = shape.safeParse(value);
    return parsed.success ? { kind: "ok", value: parsed.data } : { kind: "invalid" };
    // oxlint-disable-next-line eslint/preserve-caught-error -- a refinement in the suite's shape threw, and what it threw may quote the value
  } catch {
    return { kind: "invalid" };
  }
}

export const MODES = ["with-skill", "without-skill"] as const;
export type Mode = (typeof MODES)[number];
export const WITH_SKILL: Mode = "with-skill";
export const WITHOUT_SKILL: Mode = "without-skill";

export const modesOf = (skill: boolean, modes: readonly Mode[]): Mode[] =>
  modes.filter((mode) => mode === WITHOUT_SKILL || skill);

/** The CLI a run puts on PATH: its name, its entry point, and the names of its Skills. */
export interface RunCli {
  readonly name: string;
  readonly entry: string;
  readonly skills: readonly string[];
}

export interface RunSpec {
  readonly task: Task;
  readonly ref: string;
  readonly cli: RunCli;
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
  /** What the task's observation recorded from the run's Bash calls; null for a task without one. */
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

const shim = (entry: string): string =>
  `#!/bin/sh\nexec ${shellQuoted(process.execPath)} --conditions=source ${shellQuoted(entry)} "$@"\n`;

const unobserved = (task: Task): Recorded | null =>
  task.observation === undefined ? null : { label: task.observation.label, value: null };

const shellCallOf = ({ command, result }: BashCall): ShellCall => ({
  command,
  ran: result.kind === "result" ? !result.isError : null,
});

type Observation = { readonly recorded: Recorded | null } | { readonly problem: Outcome };

async function observationOf(task: Task, trace: Trace): Promise<Observation> {
  const { observation } = task;
  if (observation === undefined) return { recorded: null };
  const observed = await called(Observed, () => observation.observe(trace.calls.map(shellCallOf)));
  if (observed.kind !== "ok") {
    return { problem: { kind: "error", reason: `observation-${observed.kind}` } };
  }
  return { recorded: { label: observation.label, value: observed.value } };
}

/** A run's outcome and what its observation recorded; a failed observation makes a scored run an error. */
function withObservation(
  outcome: Outcome,
  observed: Observation,
  task: Task,
): { readonly outcome: Outcome; readonly recorded: Recorded | null } {
  if (!("problem" in observed)) return { outcome, recorded: observed.recorded };
  return {
    outcome: outcome.kind === "error" ? outcome : observed.problem,
    recorded: unobserved(task),
  };
}

export interface RunFolder {
  /** The working directory, where a with-skill run's Skill goes. */
  readonly work: string;
  readonly home: string;
  /** First on the run's PATH. */
  readonly bin: string;
  /** Where the task keeps the state it scores, outside the working directory. */
  readonly state: string;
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
      state: join(root, "store"),
    };
    await Promise.all([
      mkdir(folder.work),
      mkdir(folder.home),
      mkdir(folder.bin),
      mkdir(folder.state),
    ]);
    return await use(folder);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export const runPath = (folder: RunFolder): string => `${folder.bin}:${SYSTEM_PATH}`;

export function runOne(spec: RunSpec, context: RunContext): Promise<RunRecord> {
  return inRunFolder(context.tempBase, async (folder) => {
    const { work, home, bin, state } = folder;
    const record = (
      outcome: Outcome,
      trace?: Trace,
      recorded: Recorded | null = unobserved(spec.task),
    ): RunRecord => ({
      task: spec.task.id,
      ref: spec.ref,
      mode: spec.mode,
      repeat: spec.repeat,
      outcome,
      bash: trace?.bash ?? 0,
      read: trace?.read ?? 0,
      tokens: trace?.tokens ?? NO_TOKENS,
      version: trace?.version ?? null,
      recorded,
    });
    const setup = await called(TaskEnv, () => spec.task.setup({ dir: state }));
    if (setup.kind !== "ok") return record({ kind: "error", reason: `setup-${setup.kind}` });
    const taskEnv = setup.value;
    await writeFile(join(bin, spec.cli.name), shim(spec.cli.entry), { mode: 0o755 });
    if (spec.skill !== null) await installSkill(spec.skill, work);
    if (context.signal.aborted) return record({ kind: "error", reason: "cancelled" });
    const spawned = await spawnClaude({
      claude: context.claude,
      args: claudeArgs(context.model, spec.task.prompt),
      cwd: work,
      env: {
        ...taskEnv,
        ...NO_UPDATE_CHECK_ENV,
        PATH: runPath(folder),
        HOME: home,
        CLAUDE_CODE_OAUTH_TOKEN: context.token,
      },
      clock: context.clock,
      signal: context.signal,
      watch: initProblemOfLine(spec.mode, spec.cli.skills),
    });
    const trace = readStream(spawned.lines, spec.mode, spec.cli.skills);
    const outcome = await outcomeOf(spec.task, spawned, trace, state);
    const observed = withObservation(outcome, await observationOf(spec.task, trace), spec.task);
    return record(observed.outcome, trace, observed.recorded);
  });
}

async function outcomeOf(
  task: Task,
  spawned: Spawned,
  trace: Trace,
  state: string,
): Promise<Outcome> {
  if (spawned.stopped === "timeout") return { kind: "failed", reason: "timeout" };
  if (spawned.stopped !== null) return { kind: "error", reason: spawned.stopped };
  if (trace.rateLimited) return { kind: "error", reason: "rate-limit" };
  if (trace.apiError !== null) return { kind: "error", reason: `api-error:${trace.apiError}` };
  if (trace.initProblem !== null) return { kind: "error", reason: trace.initProblem };
  if (!trace.finished) return { kind: "error", reason: "no-result" };
  if (trace.resultError) return { kind: "error", reason: "result-error" };
  if (spawned.signal !== null) return { kind: "error", reason: `signal-${spawned.signal}` };
  if (spawned.exitCode !== 0)
    return { kind: "error", reason: `exit-${spawned.exitCode ?? "unknown"}` };
  const scored = await called(VerdictShape, () => task.score({ dir: state, answer: trace.answer }));
  if (scored.kind !== "ok") return { kind: "error", reason: `score-${scored.kind}` };
  const verdict = scored.value;
  return verdict.passed ? { kind: "passed" } : { kind: "failed", reason: verdict.reason ?? "" };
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
  const results = Array.from<R>({ length: items.length });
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
