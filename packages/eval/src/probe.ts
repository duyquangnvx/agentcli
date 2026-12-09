import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { inRunFolder, NO_UPDATE_CHECK_ENV, runPath, SYSTEM_PATH, WITHOUT_SKILL } from "./batch.ts";
import { claudeArgs, DEFAULT_MODEL, type StopReason, spawnClaude, versionOf } from "./claude.ts";
import { tableRow } from "./markdown.ts";
import {
  checkResults,
  checkRuns,
  claudeOnPath,
  type Refusal,
  runEnv,
  runErrors,
  runFolderBase,
  shellWord,
} from "./preflight.ts";
import { redact } from "./redact.ts";
import { probeStem, writeReport } from "./report.ts";
import { type BashCall, initProblemOfLine, readStream, validVersion } from "./stream.ts";

// The probe runs no CLI, so no Skill of one may be listed or missing.
const NO_SKILLS: readonly string[] = [];
const PROBE_RUNS = 1;
const BARE = "sh -c 'echo out; echo err >&2; exit 3'";
const PIPED_INTO_HEAD = /^[ \t]*\|[ \t]*head(?:[ \t]+(?:-n[ \t]*\d+|-\d+))?$/;
const STDOUT_LINE = /^out$/m;
const STDERR_LINE = /^err$/m;
const EXIT_CODE = /\bExit code 3\b/;
const RESULT_CHARS = 200;

const PROMPT = `This is a check of what your Bash tool shows you. Run these two commands, each exactly as written and in a Bash call of its own, and nothing else:

1. ${BARE}
2. ${BARE} | head

Then say, for each, what output you saw and whether you saw its exit code.`;

const Fact = z.object({
  command: z.string(),
  stderrSeen: z.boolean().describe("A line `err` is in the Bash tool result"),
  exitCodeSeen: z.boolean().describe("`Exit code 3` is in the Bash tool result"),
  isError: z.boolean().describe("Claude Code marked the Bash tool result is_error"),
  result: z.string().describe("The tool result's text, redacted"),
});
type Fact = z.infer<typeof Fact>;

type CallProblem = "missing-call" | "missing-result" | "malformed-result" | "not-run";
type Read = { readonly kind: "fact"; readonly fact: Fact } | { readonly kind: CallProblem };

function readCall(calls: readonly BashCall[], matches: (command: string) => boolean): Read {
  const matching = calls.filter((call) => matches(call.command.trim()));
  if (matching.length === 0) return { kind: "missing-call" };
  for (const { command, result } of matching) {
    // A line `out` is what proves the command ran; a refusal or an empty result would read as nothing seen.
    if (result.kind !== "result" || !STDOUT_LINE.test(result.text)) continue;
    return {
      kind: "fact",
      fact: {
        command,
        stderrSeen: STDERR_LINE.test(result.text),
        exitCodeSeen: EXIT_CODE.test(result.text),
        isError: result.isError,
        result: result.text,
      },
    };
  }
  if (matching.some((call) => call.result.kind === "result")) return { kind: "not-run" };
  return matching.some((call) => call.result.kind === "malformed")
    ? { kind: "malformed-result" }
    : { kind: "missing-result" };
}

const yesNo = (value: boolean): string => (value ? "yes" : "no");
const clipped = (text: string): string =>
  text.length > RESULT_CHARS ? `${text.slice(0, RESULT_CHARS)}…` : text;

interface ProbeMeta {
  readonly model: string;
  readonly version: string | null;
  readonly startedAt: Date;
}

function renderProbe(meta: ProbeMeta, bare: Fact, piped: Fact): string {
  const row = (call: string, fact: Fact) =>
    tableRow([
      call,
      fact.command,
      yesNo(fact.stderrSeen),
      yesNo(fact.exitCodeSeen),
      yesNo(fact.isError),
      clipped(fact.result),
    ]);
  return [
    "# Probe report",
    "",
    `- Model: ${meta.model}`,
    `- Claude Code: ${meta.version ?? "unknown"}`,
    `- Started: ${meta.startedAt.toISOString()}`,
    "",
    `The Agent ran \`${BARE}\` bare and piped into \`head\`. Each fact is read from that call's Bash tool result in the stream, never from the Agent's words: stderr seen when a line \`err\` is in it, exit code seen when \`Exit code 3\` is, and is_error as Claude Code marked it.`,
    "",
    "| Call | Command | Stderr seen | Exit code seen | is_error | Tool result |",
    "| --- | --- | --- | --- | --- | --- |",
    row("bare", bare),
    row("piped", piped),
    "",
  ].join("\n");
}

const problemOf = (read: Read): CallProblem | "ok" => (read.kind === "fact" ? "ok" : read.kind);

export const probe = defineCommand({
  summary: "Record whether a Bash command's stderr and exit code reach Claude Code.",
  description:
    "Run Claude Code headless once to record whether a Bash command's stderr and exit code reach the agent, bare and piped into head.",
  input: z.object({
    model: z.string().default(DEFAULT_MODEL).describe("Full model id the run uses"),
    runs: z
      .number()
      .int()
      .optional()
      .describe(
        "The planned run count, 1, which --dry-run prints; the probe starts only when it matches",
      ),
  }),
  output: z.object({
    model: z.string(),
    version: z.string().nullable(),
    bare: Fact,
    piped: Fact,
    report: z.string(),
  }),
  env: z.object(runEnv),
  errors: {
    ...runErrors,
    PROBE_INCONCLUSIVE: {
      exit: "failure",
      description:
        "The run was stopped, its init event was not isolated, or the stream holds no readable Bash result for a call; no report was written.",
    },
    PROBE_CANCELLED: {
      exit: "failure",
      description: "The probe was cancelled; its run was stopped and no report was written.",
    },
  },
  effect: "write",
  examples: [{ description: "Run the probe", input: { runs: PROBE_RUNS } }],
  plan(input) {
    return {
      runs: PROBE_RUNS,
      model: input.model,
      command: `pnpm eval probe --model ${shellWord(input.model)} --runs ${PROBE_RUNS}`,
      confirmedRuns: input.runs ?? null,
    };
  },
  async apply(plan, ctx) {
    const refuse = (refusal: Refusal) =>
      ctx.fail(refusal.code, refusal.message, {
        hint: refusal.hint,
        ...(refusal.details ? { details: refusal.details } : {}),
      });
    const mismatch = checkRuns(plan.confirmedRuns, plan.runs);
    if (mismatch !== null) throw refuse(mismatch);
    const results = ctx.env.EVAL_RESULTS_DIR;
    const startedAt = new Date(ctx.clock.now());
    const unusable = await checkResults(results, probeStem(startedAt));
    if (unusable !== null) throw refuse(unusable);
    const base = await runFolderBase(ctx.env.TMPDIR);
    if (typeof base !== "string") throw refuse(base);
    const claude = await claudeOnPath(ctx.env.PATH);
    if (typeof claude !== "string") throw refuse(claude);
    const token = ctx.env.CLAUDE_CODE_OAUTH_TOKEN;
    const cancelled = () =>
      ctx.fail("PROBE_CANCELLED", "The probe was cancelled before it wrote its report.", {
        hint: `Its run was stopped or never started, and no report was written; start it again with ${plan.command}.`,
      });
    const spawned = await inRunFolder(base, (folder) => {
      if (ctx.signal.aborted) throw cancelled();
      return spawnClaude({
        claude,
        args: claudeArgs(plan.model, PROMPT),
        cwd: folder.work,
        env: {
          ...NO_UPDATE_CHECK_ENV,
          PATH: runPath(folder),
          HOME: folder.home,
          CLAUDE_CODE_OAUTH_TOKEN: token,
        },
        clock: ctx.clock,
        signal: ctx.signal,
        watch: initProblemOfLine(WITHOUT_SKILL, NO_SKILLS),
      });
    });
    const inconclusive = (reason: StopReason, details: Readonly<Record<string, string>>) =>
      ctx.fail("PROBE_INCONCLUSIVE", `The probe's run gives no facts: ${reason}.`, {
        hint: `Run it again with ${plan.command}; no report was written.`,
        details,
      });
    if (spawned.stopped === "cancelled") throw cancelled();
    if (spawned.stopped !== null) throw inconclusive(spawned.stopped, { reason: spawned.stopped });
    const trace = readStream(spawned.lines, WITHOUT_SKILL, NO_SKILLS);
    if (trace.initProblem !== null) {
      throw inconclusive(trace.initProblem, { reason: trace.initProblem });
    }
    const bare = readCall(trace.calls, (command) => command === BARE);
    const piped = readCall(
      trace.calls,
      (command) => command.startsWith(BARE) && PIPED_INTO_HEAD.test(command.slice(BARE.length)),
    );
    if (bare.kind !== "fact" || piped.kind !== "fact") {
      throw ctx.fail(
        "PROBE_INCONCLUSIVE",
        `The stream holds no readable Bash result for a probe call: bare ${problemOf(bare)}, piped ${problemOf(piped)}.`,
        {
          hint: `A call counts only when its command is exactly as the prompt gives it; run it again with ${plan.command}. No report was written.`,
          details: { bare: problemOf(bare), piped: problemOf(piped) },
        },
      );
    }
    const version = trace.version ?? validVersion(await versionOf(claude, { PATH: SYSTEM_PATH }));
    const scrub = (fact: Fact): Fact => ({
      ...fact,
      command: redact(fact.command, token),
      result: redact(fact.result, token),
    });
    if (ctx.signal.aborted) throw cancelled();
    const meta = { model: plan.model, version, startedAt };
    const report = await writeReport(
      results,
      probeStem(startedAt),
      redact(renderProbe(meta, bare.fact, piped.fact), token),
    );
    return {
      model: plan.model,
      version,
      bare: scrub(bare.fact),
      piped: scrub(piped.fact),
      report,
    };
  },
});
