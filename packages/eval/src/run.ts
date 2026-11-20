import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import {
  CHECKOUT_EXAMPLE,
  inPool,
  MODES,
  type Mode,
  modesOf,
  type RunRecord,
  type RunSpec,
  runOne,
  SYSTEM_PATH,
  WITH_SKILL,
} from "./batch.ts";
import { findOnPath, versionOf } from "./claude.ts";
import { redact } from "./redact.ts";
import {
  buildRefs,
  EXAMPLE_PATH,
  findBuilder,
  removeWorktrees,
  resolveRefs,
  type Worktree,
} from "./refs.ts";
import {
  latestTokens,
  probeReportName,
  type RefMeta,
  renderReport,
  writeReport,
} from "./report.ts";
import { checkSkill, SKILL_FILE, type SkillSource } from "./skill.ts";
import { validVersion } from "./stream.ts";
import { type Task, taskById, taskIds } from "./tasks.ts";
import { priceOf, RUN_TOKENS_GUESS, totalOf } from "./tokens.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_PARALLEL = 3;
export const DEFAULT_REPEATS = 5;
const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));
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
  HOME: z.string().optional().describe("Passed to git and pnpm when building a --ref"),
  EVAL_REPO: z
    .string()
    .default(CHECKOUT)
    .describe(
      "Git repository whose commits --ref names and where their worktrees are added (default this checkout)",
    ),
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

function runSpecs(
  batch: Batch,
  examples: ReadonlyMap<string, string>,
  skills: ReadonlyMap<string, SkillSource>,
): RunSpec[] {
  const tasks = batch.tasks.map(taskById).filter((t): t is Task => t !== undefined);
  const repeats = Array.from({ length: batch.repeats }, (_, i) => i + 1);
  return repeats.flatMap((repeat) =>
    batch.refs.flatMap(({ name, skill }) =>
      modesOf(skill, batch.modes).flatMap((mode) =>
        tasks.map((task) => ({
          task,
          ref: name,
          example: examples.get(name) ?? CHECKOUT_EXAMPLE,
          mode,
          skill: mode === WITH_SKILL ? (skills.get(name) ?? null) : null,
          repeat,
        })),
      ),
    ),
  );
}

const givenRuns = (confirmed: number | null): string =>
  confirmed === null ? "No --runs given" : `--runs ${confirmed}`;

type RunFolderBase =
  | { readonly kind: "ok"; readonly path: string }
  | { readonly kind: "unresolved"; readonly code: string }
  | { readonly kind: "unsafe"; readonly path: string; readonly settings: string };

/** Resolves the folder runs are made in, refusing one under Claude Code settings a run's walk up from its cwd would load. */
async function runFolderBase(tmp: string): Promise<RunFolderBase> {
  let path: string;
  try {
    path = await realpath(tmp);
  } catch (error) {
    return { kind: "unresolved", code: codeOf(error) };
  }
  const settings = await settingsAbove(path);
  return settings === null ? { kind: "ok", path } : { kind: "unsafe", path, settings };
}

type SkillsChecked =
  | { readonly kind: "ok"; readonly sources: ReadonlyMap<string, SkillSource> }
  | { readonly kind: "unsafe"; readonly ref: string; readonly reason: string };

/** Checks the Skill of each ref that runs with it, from its built example, before any run. */
async function checkedSkills(
  modes: readonly Mode[],
  refs: readonly RefMeta[],
  examples: ReadonlyMap<string, string>,
): Promise<SkillsChecked> {
  const sources = new Map<string, SkillSource>();
  if (!modes.includes(WITH_SKILL)) return { kind: "ok", sources };
  for (const ref of refs.filter((r) => r.skill)) {
    const checked = await checkSkill(examples.get(ref.name) ?? CHECKOUT_EXAMPLE);
    if (checked.kind === "unsafe") return { kind: "unsafe", ref: ref.name, reason: checked.reason };
    sources.set(ref.name, checked.source);
  }
  return { kind: "ok", sources };
}

export const run = defineCommand({
  description: "Run Claude Code headless on the eval tasks and write a report.",
  input: z.object({
    task: z
      .array(z.number().int())
      .default(taskIds)
      .describe("Task number to run; repeat the flag for several (default all)"),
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
    UNKNOWN_TASK: { exit: "usage", description: "--task names no eval task." },
    UNKNOWN_REF: { exit: "usage", description: "--ref names no commit of this repo." },
    DUPLICATE_REF: { exit: "usage", description: "The same --ref is given twice." },
    REF_UNSUPPORTED: {
      exit: "usage",
      description: `--ref names a commit whose ${EXAMPLE_PATH} is missing, as before the kernel rewrite, or not a regular file; or, in the with-skill mode, the example's Skill, its docs or a link in them lead outside the example.`,
    },
    TOOL_NOT_FOUND: {
      exit: "failure",
      description: "--ref is given but `git` or `pnpm` is not on PATH.",
    },
    REF_BUILD_FAILED: {
      exit: "failure",
      description: "A --ref's worktree could not be added or installed; no run started.",
    },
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
  examples: [
    {
      description: "Run task 2 five times without the Skill",
      input: { task: [2], mode: ["without-skill"], runs: 5 },
    },
  ],
  async plan(input, ctx) {
    const unknown = input.task.filter((id) => taskById(id) === undefined);
    if (unknown.length > 0) {
      throw ctx.fail("UNKNOWN_TASK", `No eval task ${unknown.join(", ")}.`, {
        hint: `Tasks: ${taskIds().join(", ")}.`,
      });
    }
    const results = ctx.env.EVAL_RESULTS_DIR;
    const resolved =
      input.ref.length === 0
        ? null
        : await resolveRefs(ctx.env, resolve(ctx.env.EVAL_REPO), input.ref);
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
        hint: `Pass a ref from after the example moved to ${EXAMPLE_PATH}.`,
      });
    }
    if (resolved?.kind === "unknown") {
      throw ctx.fail("UNKNOWN_REF", `Ref ${resolved.ref} names no commit of this repo.`, {
        hint: "Pass a branch, tag or commit that `git rev-parse` reads in this checkout.",
      });
    }
    const refs: readonly RefMeta[] = resolved?.variants ?? [
      { name: "checkout", commit: null, skill: await isFile(join(CHECKOUT, SKILL_FILE)) },
    ];
    const modes = MODES.filter((mode) => input.mode.includes(mode));
    const runs =
      input.task.length *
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
      ...input.task.map((id) => `--task ${id}`),
      ...input.ref.map((ref) => `--ref ${shellWord(ref)}`),
      ...modes.map((mode) => `--mode ${mode}`),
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
      throw ctx.fail(
        "RUNS_MISMATCH",
        `${givenRuns(plan.confirmedRuns)}, but this batch is ${plan.runs} runs.`,
        {
          hint: `Check the plan and its estimate with --dry-run, then pass --runs ${plan.runs} to start it.`,
          details: { plannedRuns: plan.runs },
        },
      );
    }
    const results = ctx.env.EVAL_RESULTS_DIR;
    try {
      await mkdir(results, { recursive: true });
      await probeReportName(results, new Date(ctx.clock.now()), plan.refs);
    } catch (error) {
      throw ctx.fail("RESULTS_DIR_UNUSABLE", `Cannot write to ${results}: ${codeOf(error)}.`, {
        hint: "Point EVAL_RESULTS_DIR at a folder you can write that takes file names of 255 bytes.",
      });
    }
    const base = await runFolderBase(ctx.env.TMPDIR);
    if (base.kind === "unresolved") {
      throw ctx.fail(
        "RUN_FOLDER_UNSAFE",
        `Cannot resolve TMPDIR ${ctx.env.TMPDIR}: ${base.code}.`,
        {
          hint: "Point TMPDIR at an existing folder outside any checkout.",
        },
      );
    }
    if (base.kind === "unsafe") {
      throw ctx.fail(
        "RUN_FOLDER_UNSAFE",
        `Run folders in ${base.path} would load ${base.settings}.`,
        {
          hint: "Point TMPDIR at a folder with no CLAUDE.md, CLAUDE.local.md or .claude/ in it or above it.",
        },
      );
    }
    const tempBase = base.path;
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
      const path = await writeReport(results, meta, redact(renderReport(meta, records), token));
      return { ...tallyOf(records), report: path };
    };
    if (plan.runs === 0) return report([], null, new Date(ctx.clock.now()));
    const claude = await findOnPath("claude", ctx.env.PATH);
    if (claude === null) {
      throw ctx.fail("CLAUDE_NOT_FOUND", "No `claude` on PATH.", {
        hint: "Install Claude Code, or put the folder holding `claude` on PATH.",
      });
    }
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
      const built = await buildRefs(builder, variants, tempBase, ctx.signal, keep, log);
      if (built.kind === "cancelled") throw cancelled();
      if (built.kind === "failed") {
        throw ctx.fail("REF_BUILD_FAILED", `Cannot build ref ${built.ref}: ${built.step} failed.`, {
          hint: "Check that the ref's lockfile installs with this pnpm; no run was started.",
          details: { ref: built.ref, step: built.step, output: redact(built.output, token) },
        });
      }
      const skills = await checkedSkills(plan.modes, running, built.examples);
      if (skills.kind === "unsafe") {
        throw ctx.fail(
          "REF_UNSUPPORTED",
          `Ref ${skills.ref} cannot run with its Skill: ${skills.reason}.`,
          {
            hint: "Keep the example's Skill, its docs and every link in them inside the example, or run that ref with --mode without-skill.",
          },
        );
      }
      const startedAt = new Date(ctx.clock.now());
      const specs = runSpecs(plan, built.examples, skills.sources);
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
