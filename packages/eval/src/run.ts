import { stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import {
  inPool,
  MODES,
  type Mode,
  modesOf,
  type RunCli,
  type RunRecord,
  type RunSpec,
  runOne,
  SYSTEM_PATH,
  WITH_SKILL,
} from "./batch.ts";
import { DEFAULT_MODEL, versionOf } from "./claude.ts";
import {
  checkResults,
  checkRuns,
  claudeOnPath,
  codeOf,
  type Refusal,
  runEnv,
  runErrors,
  runFolderBase,
  shellWord,
} from "./preflight.ts";
import { redact } from "./redact.ts";
import {
  buildRefs,
  type CliPaths,
  findBuilder,
  removeWorktrees,
  resolveRefs,
  type Worktree,
} from "./refs.ts";
import { batchStem, latestTokens, type RefMeta, renderReport, writeReport } from "./report.ts";
import { checkSkill, type SkillSource, skillNameOf } from "./skill.ts";
import { validVersion } from "./stream.ts";
import { type LoadedSuite, loadSuite, type Task } from "./suite.ts";
import { priceOf, RUN_TOKENS_GUESS, totalOf } from "./tokens.ts";

export const DEFAULT_PARALLEL = 3;
export const DEFAULT_REPEATS = 5;
const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));
const DEFAULT_SUITE = fileURLToPath(new URL("./todo-suite.ts", import.meta.url));
const SKILL_FILE = "SKILL.md";
const ESTIMATE_GUESS = "guess";

const env = z.object({
  ...runEnv,
  HOME: z.string().optional().describe("Passed to git and pnpm when building a --ref"),
  EVAL_REPO: z
    .string()
    .default(CHECKOUT)
    .describe(
      "Git repository whose commits --ref names and where their worktrees are added (default this checkout)",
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

interface Batch {
  readonly tasks: readonly number[];
  readonly refs: readonly RefMeta[];
  readonly modes: readonly Mode[];
  readonly repeats: number;
}

const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isFile(),
    () => false,
  );

/** The suite's package folder relative to this repo, so a ref's worktree holds it at the same place; null when outside. */
const inRepo = (suite: LoadedSuite): string | null => {
  const rel = relative(CHECKOUT, suite.packageDir);
  return rel.startsWith("..") || isAbsolute(rel) ? null : rel;
};

const cliPaths = (suite: LoadedSuite, rel: string): CliPaths => ({
  entry: join(rel, suite.entry),
  skills: suite.skills.map((folder) => join(rel, folder, SKILL_FILE)),
});

const hasSkills = async (suite: LoadedSuite): Promise<boolean> =>
  suite.skills.length > 0 &&
  (await Promise.all(suite.skills.map((f) => isFile(join(suite.packageDir, f, SKILL_FILE))))).every(
    Boolean,
  );

/** The suite's package folder in the ref's worktree, or the suite's own for the checkout. */
const packageDirOf = (suite: LoadedSuite, tree: string | undefined): string => {
  const rel = inRepo(suite);
  return tree === undefined || rel === null ? suite.packageDir : join(tree, rel);
};

const runCliOf = (suite: LoadedSuite, packageDir: string): RunCli => ({
  name: suite.cli,
  entry: join(packageDir, suite.entry),
  skills: suite.skills.map(skillNameOf),
});

type Picked =
  | {
      readonly kind: "ok";
      readonly suite: LoadedSuite;
      readonly tasks: readonly number[];
      readonly rel: string | null;
    }
  | {
      readonly kind: "refused";
      readonly code: "SUITE_INVALID" | "UNKNOWN_TASK" | "REF_UNSUPPORTED";
      readonly message: string;
      readonly hint: string;
      readonly details?: Readonly<Record<string, unknown>>;
    };

/** Loads the suite at `path` and picks its tasks, all of them when `task` is undefined. */
async function pickSuite(
  path: string,
  task: readonly number[] | undefined,
  withRefs: boolean,
): Promise<Picked> {
  const loaded = await loadSuite(path);
  if (loaded.kind === "invalid") {
    return {
      kind: "refused",
      code: "SUITE_INVALID",
      message: `--suite ${path} is not a suite.`,
      hint: "Pass a module whose default export is { packageDir, tasks }.",
      details: { problem: loaded.problem },
    };
  }
  const { suite } = loaded;
  const ids = suite.tasks.map((t) => t.id);
  const tasks = task ?? ids;
  const unknown = tasks.filter((id) => !ids.includes(id));
  if (unknown.length > 0) {
    return {
      kind: "refused",
      code: "UNKNOWN_TASK",
      message: `No eval task ${unknown.join(", ")}.`,
      hint: `Tasks: ${ids.join(", ")}.`,
    };
  }
  const rel = inRepo(suite);
  if (withRefs && rel === null) {
    return {
      kind: "refused",
      code: "REF_UNSUPPORTED",
      message: `The suite's CLI, ${suite.packageDir}, is not in this repo.`,
      hint: "Run a suite whose CLI lies outside this repo without --ref.",
    };
  }
  return { kind: "ok", suite, tasks, rel };
}

function runSpecs(
  batch: Batch,
  suite: LoadedSuite,
  trees: ReadonlyMap<string, string>,
  skills: ReadonlyMap<string, SkillSource>,
): RunSpec[] {
  const tasks = batch.tasks
    .map((id) => suite.tasks.find((t) => t.id === id))
    .filter((t): t is Task => t !== undefined);
  const repeats = Array.from({ length: batch.repeats }, (_, i) => i + 1);
  return repeats.flatMap((repeat) =>
    batch.refs.flatMap(({ name, skill }) =>
      modesOf(skill, batch.modes).flatMap((mode) =>
        tasks.map((task) => ({
          task,
          ref: name,
          cli: runCliOf(suite, packageDirOf(suite, trees.get(name))),
          mode,
          skill: mode === WITH_SKILL ? (skills.get(name) ?? null) : null,
          repeat,
        })),
      ),
    ),
  );
}

type SkillsChecked =
  | { readonly kind: "ok"; readonly sources: ReadonlyMap<string, SkillSource> }
  | { readonly kind: "unsafe"; readonly ref: string; readonly reason: string };

/** Checks the Skills of each ref that runs with them, from its built CLI, before any run. */
async function checkedSkills(
  modes: readonly Mode[],
  refs: readonly RefMeta[],
  suite: LoadedSuite,
  trees: ReadonlyMap<string, string>,
): Promise<SkillsChecked> {
  const sources = new Map<string, SkillSource>();
  if (!modes.includes(WITH_SKILL)) return { kind: "ok", sources };
  for (const ref of refs.filter((r) => r.skill)) {
    const checked = await checkSkill(packageDirOf(suite, trees.get(ref.name)), suite.skills);
    if (checked.kind === "unsafe") return { kind: "unsafe", ref: ref.name, reason: checked.reason };
    sources.set(ref.name, checked.source);
  }
  return { kind: "ok", sources };
}

export const run = defineCommand({
  description: "Run Claude Code headless on the eval tasks and write a report.",
  input: z.object({
    suite: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Module whose default export is a CLI's own tasks and its package folder (default the example todo CLI's)",
      ),
    task: z
      .array(z.number().int())
      .optional()
      .describe("Task number to run; repeat the flag for several (default all of the suite's)"),
    ref: z
      .array(z.string().min(1))
      .default([])
      .describe(
        "Git ref to build in a worktree and run; repeat the flag to compare refs, each against the first (default the checkout as it is)",
      ),
    mode: z
      .array(z.enum(MODES))
      .min(1)
      .default([...MODES])
      .describe(
        "Mode to run: with-skill installs the example's Skill as a project Skill, without-skill does not; repeat the flag for both (default both)",
      ),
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
    SUITE_INVALID: {
      exit: "usage",
      description:
        "--suite names no module whose default export is a suite, or its CLI's package.json does not name one command in bin.",
    },
    UNKNOWN_TASK: { exit: "usage", description: "--task names no task of the suite." },
    UNKNOWN_REF: { exit: "usage", description: "--ref names no commit of this repo." },
    DUPLICATE_REF: { exit: "usage", description: "The same --ref is given twice." },
    REF_UNSUPPORTED: {
      exit: "usage",
      description:
        "--ref names a commit whose CLI entry point is missing, as before the kernel rewrite, or not a regular file; or the suite's CLI lies outside this repo; or, in the with-skill mode, the CLI's Skills, its docs or a link in them lead outside its package.",
    },
    TOOL_NOT_FOUND: {
      exit: "failure",
      description: "--ref is given but `git` or `pnpm` is not on PATH.",
    },
    REF_BUILD_FAILED: {
      exit: "failure",
      description: "A --ref's worktree could not be added or installed; no run started.",
    },
    ...runErrors,
    BATCH_CANCELLED: {
      exit: "failure",
      description: "The batch was cancelled; its runs were stopped and no report was written.",
    },
  },
  effect: "write",
  examples: [
    {
      description: "Run task 2 five times without the Skill",
      input: { task: [2], mode: ["without-skill"], runs: 5 },
    },
  ],
  async plan(input, ctx) {
    const picked = await pickSuite(input.suite ?? DEFAULT_SUITE, input.task, input.ref.length > 0);
    if (picked.kind === "refused") {
      throw ctx.fail(picked.code, picked.message, { hint: picked.hint, details: picked.details });
    }
    const { suite, tasks, rel } = picked;
    const results = ctx.env.EVAL_RESULTS_DIR;
    const resolved =
      input.ref.length === 0
        ? null
        : await resolveRefs(
            ctx.env,
            resolve(ctx.env.EVAL_REPO),
            input.ref,
            cliPaths(suite, rel ?? ""),
          );
    if (resolved?.kind === "duplicate") {
      throw ctx.fail("DUPLICATE_REF", `--ref ${resolved.ref} is given twice.`, {
        hint: "Give each ref once.",
      });
    }
    if (resolved?.kind === "no-git") {
      throw ctx.fail("TOOL_NOT_FOUND", "No `git` on PATH to resolve --ref.", {
        hint: "Put the folder holding `git` on PATH, or run without --ref.",
      });
    }
    if (resolved?.kind === "unsupported") {
      throw ctx.fail("REF_UNSUPPORTED", `Ref ${resolved.ref} cannot run: ${resolved.reason}.`, {
        hint: `Pass a ref from after the CLI moved to ${cliPaths(suite, rel ?? "").entry}.`,
      });
    }
    if (resolved?.kind === "unknown") {
      throw ctx.fail("UNKNOWN_REF", `Ref ${resolved.ref} names no commit of this repo.`, {
        hint: "Pass a branch, tag or commit that `git rev-parse` reads in this checkout.",
      });
    }
    const refs: readonly RefMeta[] = resolved?.variants ?? [
      { name: "checkout", commit: null, skill: await hasSkills(suite) },
    ];
    const modes = MODES.filter((mode) => input.mode.includes(mode));
    const runs =
      tasks.length *
      input.repeats *
      refs.reduce((sum, ref) => sum + modesOf(ref.skill, modes).length, 0);
    const latest = await latestTokens(results).catch((error: unknown) => {
      throw ctx.fail("RESULTS_DIR_UNUSABLE", `Cannot read ${results}: ${codeOf(error)}.`, {
        hint: "Point EVAL_RESULTS_DIR at a folder, or remove what stands in its place.",
      });
    });
    const perRun = latest?.perRun ?? RUN_TOKENS_GUESS;
    const price = priceOf(input.model, perRun);
    const flags = [
      ...(input.suite === undefined ? [] : [`--suite ${shellWord(input.suite)}`]),
      ...tasks.map((id) => `--task ${id}`),
      ...input.ref.map((ref) => `--ref ${shellWord(ref)}`),
      ...modes.map((mode) => `--mode ${mode}`),
      `--model ${shellWord(input.model)}`,
      `--parallel ${input.parallel}`,
      `--repeats ${input.repeats}`,
      `--runs ${runs}`,
    ];
    return {
      suite: suite.path,
      cli: suite.cli,
      tasks,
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
    const picked = await pickSuite(plan.suite, plan.tasks, false);
    if (picked.kind === "refused") {
      throw ctx.fail(picked.code, picked.message, { hint: picked.hint, details: picked.details });
    }
    const { suite } = picked;
    const refuse = (refusal: Refusal) =>
      ctx.fail(refusal.code, refusal.message, {
        hint: refusal.hint,
        ...(refusal.details ? { details: refusal.details } : {}),
      });
    const mismatch = checkRuns(plan.confirmedRuns, plan.runs);
    if (mismatch !== null) throw refuse(mismatch);
    const results = ctx.env.EVAL_RESULTS_DIR;
    const unusable = await checkResults(results, batchStem(new Date(ctx.clock.now()), plan.refs));
    if (unusable !== null) throw refuse(unusable);
    const base = await runFolderBase(ctx.env.TMPDIR);
    if (typeof base !== "string") throw refuse(base);
    const tempBase = base;
    const token = ctx.env.CLAUDE_CODE_OAUTH_TOKEN;
    const report = async (
      records: readonly RunRecord[],
      version: string | null,
      startedAt: Date,
    ) => {
      const meta = {
        model: plan.model,
        version,
        refs: plan.refs,
        repeats: plan.repeats,
        startedAt,
      };
      const path = await writeReport(
        results,
        batchStem(startedAt, plan.refs),
        redact(renderReport(meta, records), token),
      );
      return { ...tallyOf(records), report: path };
    };
    if (plan.runs === 0) return report([], null, new Date(ctx.clock.now()));
    const claude = await claudeOnPath(ctx.env.PATH);
    if (typeof claude !== "string") throw refuse(claude);
    const running = plan.refs.filter((ref) => modesOf(ref.skill, plan.modes).length > 0);
    const variants = running.flatMap((ref) =>
      ref.commit === null ? [] : [{ name: ref.name, commit: ref.commit, skill: ref.skill }],
    );
    const builder = await findBuilder(ctx.env, resolve(ctx.env.EVAL_REPO), variants);
    if (builder.kind === "missing") {
      throw ctx.fail("TOOL_NOT_FOUND", `No \`${builder.tool}\` on PATH to build a --ref.`, {
        hint: `Put the folder holding \`${builder.tool}\` on PATH, or run without --ref.`,
      });
    }
    const log = (message: string) => ctx.log(redact(message, token));
    const cancelled = () =>
      ctx.fail("BATCH_CANCELLED", "The batch was cancelled before every run ended.", {
        hint: `Its runs were stopped, its worktrees removed and no report was written; start it again with ${plan.command}.`,
      });
    const worktrees: Worktree[] = [];
    try {
      const keep = (worktree: Worktree) => worktrees.push(worktree);
      const entry = cliPaths(suite, inRepo(suite) ?? "").entry;
      const built = await buildRefs(builder, variants, tempBase, ctx.signal, keep, log, entry);
      if (built.kind === "cancelled") throw cancelled();
      if (built.kind === "failed") {
        throw ctx.fail("REF_BUILD_FAILED", `Cannot build ref ${built.ref}: ${built.step} failed.`, {
          hint: "Check that the ref's lockfile installs with this pnpm; no run was started.",
          details: { ref: built.ref, step: built.step, output: redact(built.output, token) },
        });
      }
      const skills = await checkedSkills(plan.modes, running, suite, built.trees);
      if (skills.kind === "unsafe") {
        throw ctx.fail(
          "REF_UNSUPPORTED",
          `Ref ${skills.ref} cannot run with its Skill: ${skills.reason}.`,
          {
            hint: "Keep the CLI's Skills, its docs and every link in them inside its package, or run that ref with --mode without-skill.",
          },
        );
      }
      const startedAt = new Date(ctx.clock.now());
      const specs = runSpecs(plan, suite, built.trees, skills.sources);
      const context = { claude, tempBase, model: plan.model, token, clock: ctx.clock };
      const records = await inPool(specs, plan.parallel, ctx.signal, async (spec, signal) => {
        const record = await runOne(spec, { ...context, signal });
        log(summaryOf(record));
        return record;
      });
      if (ctx.signal.aborted) throw cancelled();
      const version =
        records.find((r) => r.version !== null)?.version ??
        validVersion(await versionOf(claude, { PATH: SYSTEM_PATH }));
      return await report(records, version, startedAt);
    } finally {
      for (const left of await removeWorktrees(builder, worktrees)) {
        log(`could not remove the worktree ${left}; remove it with git worktree remove --force`);
      }
    }
  },
});
