import { fileURLToPath } from "node:url";
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { inPool, type Mode, type RunRecord, type RunSpec, runOne, SYSTEM_PATH } from "./batch.ts";
import { findOnPath, versionOf } from "./claude.ts";
import { latestTokens, renderReport, writeReport } from "./report.ts";
import { type Task, taskById, taskIds } from "./tasks.ts";
import { priceOf, RUN_TOKENS_GUESS, totalOf } from "./tokens.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_PARALLEL = 3;
export const DEFAULT_REPEATS = 5;
const CHECKOUT_REF = "checkout";
const WITHOUT_SKILL: Mode = "without-skill";
const RESULTS_DIR = fileURLToPath(new URL("../results", import.meta.url));
const ESTIMATE_GUESS = "guess";

const env = z.object({
  CLAUDE_CODE_OAUTH_TOKEN: z
    .string()
    .min(1)
    .describe("Claude subscription OAuth token, passed only to each run's environment"),
  PATH: z.string().default("").describe("Where `claude` is looked up"),
  EVAL_RESULTS_DIR: z
    .string()
    .default(RESULTS_DIR)
    .describe("Folder reports are written to and the estimate reads"),
});

const Tally = z.object({
  runs: z.number().int(),
  passed: z.number().int(),
  failed: z.number().int(),
  errors: z.number().int(),
});

const tallyOf = (records: readonly RunRecord[]): z.infer<typeof Tally> => ({
  runs: records.length,
  passed: records.filter((r) => r.outcome.kind === "passed").length,
  failed: records.filter((r) => r.outcome.kind === "failed").length,
  errors: records.filter((r) => r.outcome.kind === "error").length,
});

const summaryOf = (r: RunRecord): string => {
  const detail = r.outcome.kind === "passed" ? "" : ` (${r.outcome.reason})`;
  return `task ${r.task} ${r.mode} repeat ${r.repeat}: ${r.outcome.kind}${detail}, ${r.bash} Bash, ${r.read} Read, ${totalOf(r.tokens)} tokens`;
};

export const run = defineCommand({
  description: "Run Claude Code headless on the eval tasks and write a report.",
  input: z.object({
    task: z
      .array(z.number().int())
      .default(taskIds)
      .describe("Task number to run; repeat the flag for several (default all)"),
    model: z.string().default(DEFAULT_MODEL).describe("Full model id each run uses"),
    parallel: z.number().int().min(1).default(DEFAULT_PARALLEL).describe("Runs alive at once"),
    repeats: z.number().int().min(1).default(DEFAULT_REPEATS).describe("Runs per task and mode"),
    runs: z
      .number()
      .int()
      .optional()
      .describe(
        "The planned run count, which --dry-run prints; the batch starts only when it matches",
      ),
  }),
  output: Tally.extend({ report: z.string() }),
  env,
  errors: {
    UNKNOWN_TASK: { exit: "usage", description: "--task names no eval task." },
    RUNS_MISMATCH: {
      exit: "usage",
      description: "--runs is missing or differs from the planned count.",
    },
    CLAUDE_NOT_FOUND: { exit: "failure", description: "No `claude` on PATH." },
  },
  effect: "write",
  examples: [{ description: "Run task 2 five times", input: { task: [2], runs: 5 } }],
  async plan(input, ctx) {
    const unknown = input.task.filter((id) => taskById(id) === undefined);
    if (unknown.length > 0) {
      throw ctx.fail("UNKNOWN_TASK", `No eval task ${unknown.join(", ")}.`, {
        hint: `Tasks: ${taskIds().join(", ")}.`,
      });
    }
    const refs = [CHECKOUT_REF];
    const modes = [WITHOUT_SKILL];
    const runs = input.task.length * refs.length * modes.length * input.repeats;
    const latest = await latestTokens(ctx.env.EVAL_RESULTS_DIR);
    const perRun = latest?.perRun ?? RUN_TOKENS_GUESS;
    const price = priceOf(input.model, perRun);
    return {
      tasks: input.task,
      refs,
      modes,
      repeats: input.repeats,
      runs,
      model: input.model,
      parallel: input.parallel,
      estimate: {
        source: latest?.file ?? ESTIMATE_GUESS,
        perRun,
        tokens: totalOf(perRun) * runs,
        usd: price === null ? null : price * runs,
      },
      confirmedRuns: input.runs ?? null,
    };
  },
  async apply(plan, ctx) {
    if (plan.confirmedRuns !== plan.runs) {
      const given =
        plan.confirmedRuns === null ? "No --runs given" : `--runs ${plan.confirmedRuns}`;
      throw ctx.fail("RUNS_MISMATCH", `${given}, but this batch is ${plan.runs} runs.`, {
        hint: `Check the plan and its estimate with --dry-run, then pass --runs ${plan.runs} to start it.`,
      });
    }
    const claude = await findOnPath("claude", ctx.env.PATH);
    if (claude === null) {
      throw ctx.fail("CLAUDE_NOT_FOUND", "No `claude` on PATH.", {
        hint: "Install Claude Code, or put the folder holding `claude` on PATH.",
      });
    }
    const startedAt = new Date(ctx.clock.now());
    const tasks = plan.tasks.map(taskById).filter((t): t is Task => t !== undefined);
    const specs: RunSpec[] = Array.from({ length: plan.repeats }, (_, i) => i + 1).flatMap(
      (repeat) =>
        plan.refs.flatMap((ref) =>
          plan.modes.flatMap((mode) => tasks.map((task) => ({ task, ref, mode, repeat }))),
        ),
    );
    const context = {
      claude,
      model: plan.model,
      token: ctx.env.CLAUDE_CODE_OAUTH_TOKEN,
      clock: ctx.clock,
      signal: ctx.signal,
    };
    const records = await inPool(specs, plan.parallel, async (spec) => {
      const record = await runOne(spec, context);
      ctx.log(summaryOf(record));
      return record;
    });
    const version =
      records.find((r) => r.version !== null)?.version ??
      (await versionOf(claude, { PATH: SYSTEM_PATH }));
    const meta = { model: plan.model, version, refs: plan.refs, repeats: plan.repeats, startedAt };
    const report = await writeReport(ctx.env.EVAL_RESULTS_DIR, meta, renderReport(meta, records));
    return { ...tallyOf(records), report };
  },
});
