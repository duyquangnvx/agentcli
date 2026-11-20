import { constants } from "node:fs";
import { access, lstat, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { inPool, type Mode, type RunRecord, type RunSpec, runOne, SYSTEM_PATH } from "./batch.ts";
import { findOnPath, versionOf } from "./claude.ts";
import { redact } from "./redact.ts";
import { latestTokens, renderReport, writeReport } from "./report.ts";
import { validVersion } from "./stream.ts";
import { type Task, taskById, taskIds } from "./tasks.ts";
import { priceOf, RUN_TOKENS_GUESS, totalOf } from "./tokens.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_PARALLEL = 3;
export const DEFAULT_REPEATS = 5;
const CHECKOUT_REF = "checkout";
const WITHOUT_SKILL: Mode = "without-skill";
const RESULTS_DIR = fileURLToPath(new URL("../results", import.meta.url));
const ESTIMATE_GUESS = "guess";
const SETTINGS_MARKERS = ["CLAUDE.md", "CLAUDE.local.md", ".claude"];
const PLAIN_WORD = /^[A-Za-z0-9._:/=-]+$/;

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
  TMPDIR: z
    .string()
    .default(tmpdir())
    .describe(
      "Folder each run's temporary folder is made in; no Claude Code settings may lie above it",
    ),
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

const shellWord = (value: string): string =>
  PLAIN_WORD.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

const codeOf = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown error";

async function settingsAbove(base: string): Promise<string | null> {
  for (let dir = base; ; dir = dirname(dir)) {
    for (const marker of SETTINGS_MARKERS) {
      const path = join(dir, marker);
      const found = await lstat(path).then(
        () => true,
        () => false,
      );
      if (found) return path;
    }
    if (dirname(dir) === dir) return null;
  }
}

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
    RESULTS_DIR_UNUSABLE: {
      exit: "failure",
      description: "EVAL_RESULTS_DIR cannot be read, created or written.",
    },
    RUN_FOLDER_UNSAFE: {
      exit: "failure",
      description: "TMPDIR lies under Claude Code settings a run would load.",
    },
    CLAUDE_NOT_FOUND: { exit: "failure", description: "No `claude` on PATH." },
    BATCH_CANCELLED: {
      exit: "failure",
      description: "The batch was cancelled; its runs were stopped and no report was written.",
    },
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
    const results = ctx.env.EVAL_RESULTS_DIR;
    const refs = [CHECKOUT_REF];
    const modes = [WITHOUT_SKILL];
    const runs = input.task.length * refs.length * modes.length * input.repeats;
    const latest = await latestTokens(results).catch((error: unknown) => {
      throw ctx.fail("RESULTS_DIR_UNUSABLE", `Cannot read ${results}: ${codeOf(error)}.`, {
        hint: "Point EVAL_RESULTS_DIR at a folder, or remove what stands in its place.",
      });
    });
    const perRun = latest?.perRun ?? RUN_TOKENS_GUESS;
    const price = priceOf(input.model, perRun);
    const flags = [
      ...input.task.map((id) => `--task ${id}`),
      `--model ${shellWord(input.model)}`,
      `--parallel ${input.parallel}`,
      `--repeats ${input.repeats}`,
      `--runs ${runs}`,
    ];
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
      command: `pnpm eval run ${flags.join(" ")}`,
      confirmedRuns: input.runs ?? null,
    };
  },
  async apply(plan, ctx) {
    if (plan.confirmedRuns !== plan.runs) {
      const given =
        plan.confirmedRuns === null ? "No --runs given" : `--runs ${plan.confirmedRuns}`;
      throw ctx.fail("RUNS_MISMATCH", `${given}, but this batch is ${plan.runs} runs.`, {
        hint: `Check the plan and its estimate with --dry-run, then pass --runs ${plan.runs} to start it.`,
        details: { plannedRuns: plan.runs },
      });
    }
    const results = ctx.env.EVAL_RESULTS_DIR;
    try {
      await mkdir(results, { recursive: true });
      await access(results, constants.W_OK);
    } catch (error) {
      throw ctx.fail("RESULTS_DIR_UNUSABLE", `Cannot write to ${results}: ${codeOf(error)}.`, {
        hint: "Point EVAL_RESULTS_DIR at a folder you can write.",
      });
    }
    const tempBase = await realpath(ctx.env.TMPDIR).catch((error: unknown) => {
      throw ctx.fail(
        "RUN_FOLDER_UNSAFE",
        `Cannot resolve TMPDIR ${ctx.env.TMPDIR}: ${codeOf(error)}.`,
        {
          hint: "Point TMPDIR at an existing folder outside any checkout.",
        },
      );
    });
    const settings = await settingsAbove(tempBase);
    if (settings !== null) {
      throw ctx.fail("RUN_FOLDER_UNSAFE", `Run folders in ${tempBase} would load ${settings}.`, {
        hint: "Point TMPDIR at a folder with no CLAUDE.md, CLAUDE.local.md or .claude/ in it or above it.",
      });
    }
    const claude = await findOnPath("claude", ctx.env.PATH);
    if (claude === null) {
      throw ctx.fail("CLAUDE_NOT_FOUND", "No `claude` on PATH.", {
        hint: "Install Claude Code, or put the folder holding `claude` on PATH.",
      });
    }
    const token = ctx.env.CLAUDE_CODE_OAUTH_TOKEN;
    const log = (message: string) => ctx.log(redact(message, token));
    const startedAt = new Date(ctx.clock.now());
    const tasks = plan.tasks.map(taskById).filter((t): t is Task => t !== undefined);
    const specs: RunSpec[] = Array.from({ length: plan.repeats }, (_, i) => i + 1).flatMap(
      (repeat) =>
        plan.refs.flatMap((ref) =>
          plan.modes.flatMap((mode) => tasks.map((task) => ({ task, ref, mode, repeat }))),
        ),
    );
    const context = { claude, tempBase, model: plan.model, token, clock: ctx.clock };
    const records = await inPool(specs, plan.parallel, ctx.signal, async (spec, signal) => {
      const record = await runOne(spec, { ...context, signal });
      log(summaryOf(record));
      return record;
    });
    if (ctx.signal.aborted) {
      throw ctx.fail("BATCH_CANCELLED", "The batch was cancelled before every run ended.", {
        hint: `Its runs were stopped and no report was written; start it again with ${plan.command}.`,
      });
    }
    const version =
      records.find((r) => r.version !== null)?.version ??
      validVersion(await versionOf(claude, { PATH: SYSTEM_PATH }));
    const meta = { model: plan.model, version, refs: plan.refs, repeats: plan.repeats, startedAt };
    const report = await writeReport(results, meta, redact(renderReport(meta, records), token));
    return { ...tallyOf(records), report };
  },
});
