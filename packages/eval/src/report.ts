import { createHash } from "node:crypto";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Mode, Recorded, RunRecord } from "./batch.ts";
import { ADR_REPEATS, comparisonRows, passedPerRepeat } from "./compare.ts";
import { tableRow } from "./markdown.ts";
import { type Tokens, totalOf } from "./tokens.ts";

export interface RefMeta {
  readonly name: string;
  readonly commit: string | null;
  readonly skill: boolean;
}

export interface ReportMeta {
  /** The suite's path in this repo, or its absolute path outside it. */
  readonly suite: string;
  readonly cli: string;
  readonly model: string;
  readonly version: string | null;
  readonly refs: readonly RefMeta[];
  readonly repeats: number;
  readonly startedAt: Date;
}

const NONE = "–";
const STARTED = /^- Started: (\S+)$/m;
const SUITE = /^- Suite: (.+)$/m;
/** Reports from before suites had no Suite line; each of them ran the example todo CLI's tasks. */
const TODO_SUITE = "packages/eval/src/todo-suite.ts";
const SCORED = /^- Scored runs: (\d+)$/m;
const MEAN_TOKENS =
  /^- Mean tokens per run: input (\d+), cache writes (\d+), cache reads (\d+), output (\d+)$/m;

const range = (values: readonly number[]): string =>
  values.length === 0 ? NONE : `${Math.min(...values)}–${Math.max(...values)}`;

const meanTokens = (runs: readonly RunRecord[]): Tokens => {
  const mean = (pick: (t: Tokens) => number) =>
    runs.length === 0
      ? 0
      : Math.round(runs.reduce((sum, r) => sum + pick(r.tokens), 0) / runs.length);
  return {
    input: mean((t) => t.input),
    cacheWrites: mean((t) => t.cacheWrites),
    cacheReads: mean((t) => t.cacheReads),
    output: mean((t) => t.output),
  };
};

const recordedCount = (runs: readonly RunRecord[]): string => {
  const label = runs.find((r) => r.recorded !== null)?.recorded?.label;
  if (label === undefined) return NONE;
  const said = runs.filter((r) => r.recorded?.value != null);
  return `${label} ${said.filter((r) => r.recorded?.value === true).length}/${said.length}`;
};

const yesNo = (recorded: Recorded | null): string => {
  if (recorded === null || recorded.value === null) return NONE;
  return recorded.value ? "yes" : "no";
};

const groupKey = (r: RunRecord): string => `${r.task}\u0000${r.ref}\u0000${r.mode}`;

/** The runs of each task, ref and mode, tasks in order, then modes, then refs in the order given. */
function groupsOf(runs: readonly RunRecord[], refs: readonly string[]): RunRecord[][] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of runs) groups.set(groupKey(r), [...(groups.get(groupKey(r)) ?? []), r]);
  const sideBySide = (x: RunRecord, y: RunRecord) =>
    x.task - y.task || x.mode.localeCompare(y.mode) || refs.indexOf(x.ref) - refs.indexOf(y.ref);
  return [...groups.values()].toSorted((x, y) =>
    x[0] !== undefined && y[0] !== undefined ? sideBySide(x[0], y[0]) : 0,
  );
}

const GATE_PASSED = 4;
const GATE_RUNS = 5;

function gateOf(passed: number, scored: number): string {
  if (scored < GATE_RUNS) return "too few scored runs";
  return passed * GATE_RUNS >= scored * GATE_PASSED ? "pass" : "fail";
}

function gateRows(runs: readonly RunRecord[], refs: readonly string[]): string[] {
  return groupsOf(runs, refs).flatMap((group) => {
    const first = group[0];
    if (first === undefined) return [];
    const scored = group.filter((r) => r.outcome.kind !== "error");
    const passed = scored.filter((r) => r.outcome.kind === "passed").length;
    return [
      tableRow([
        first.task,
        first.ref,
        first.mode,
        `${passed}/${scored.length}`,
        gateOf(passed, scored.length),
      ]),
    ];
  });
}

function taskRows(runs: readonly RunRecord[], refs: readonly string[]): string[] {
  return groupsOf(runs, refs).flatMap((group) => {
    const first = group[0];
    if (first === undefined) return [];
    const scored = group.filter((r) => r.outcome.kind !== "error");
    const passed = scored.filter((r) => r.outcome.kind === "passed").length;
    const errors = group.length - scored.length;
    return [
      tableRow([
        first.task,
        first.ref,
        first.mode,
        `${passed}/${scored.length}`,
        errors,
        range(scored.map((r) => r.bash)),
        range(scored.map((r) => r.read)),
        range(scored.map((r) => totalOf(r.tokens))),
        recordedCount(scored),
      ]),
    ];
  });
}

interface Column {
  readonly ref: string;
  readonly mode: Mode;
}

function repeatTable(
  runs: readonly RunRecord[],
  refs: readonly string[],
  repeats: number,
): string[] {
  const modes = [...new Set(runs.map((r) => r.mode))].toSorted();
  const columns: Column[] = refs.flatMap((ref) =>
    modes.flatMap((mode) =>
      runs.some((r) => r.ref === ref && r.mode === mode) ? [{ ref, mode }] : [],
    ),
  );
  const counts = columns.map(({ ref, mode }) => passedPerRepeat(runs, ref, mode, repeats));
  return [
    tableRow(["Repeat", ...columns.map((c) => `${c.ref}, ${c.mode}`)]),
    `| --- |${" --- |".repeat(columns.length)}`,
    ...Array.from({ length: repeats }, (_, i) =>
      tableRow([i + 1, ...counts.map((column) => column[i] ?? 0)]),
    ),
  ];
}

const NO_SKILL = "no Skill: without-skill only";

const refLine = (ref: RefMeta): string => {
  const notes = [...(ref.commit === null ? [] : [ref.commit]), ...(ref.skill ? [] : [NO_SKILL])];
  return notes.length === 0 ? ref.name : `${ref.name} (${notes.join("; ")})`;
};

function comparison(
  runs: readonly RunRecord[],
  refs: readonly string[],
  repeats: number,
): string[] {
  const [first] = refs;
  if (refs.length < 2 || first === undefined) return ["One ref: nothing to compare."];
  return [
    `Each ref is judged against the first, ${first}. One beats the other only where their ranges do not overlap: fewer Bash and Read calls or tokens on a task's scored runs, or more tasks passed per repeat. A completion difference alone backs an ADR only with ${ADR_REPEATS} repeats.`,
    "",
    "| Task | Mode | Refs | Measure | Ranges | Verdict |",
    "| --- | --- | --- | --- | --- | --- |",
    ...comparisonRows({ refs, repeats, runs }),
  ];
}

function runRows(runs: readonly RunRecord[]): string[] {
  return runs.map((r) => {
    const reason = r.outcome.kind === "passed" ? "" : r.outcome.reason;
    const t = r.tokens;
    return tableRow([
      r.task,
      r.ref,
      r.mode,
      r.repeat,
      r.outcome.kind,
      reason,
      r.bash,
      r.read,
      t.input,
      t.cacheWrites,
      t.cacheReads,
      t.output,
      yesNo(r.recorded),
    ]);
  });
}

export function renderReport(meta: ReportMeta, runs: readonly RunRecord[]): string {
  const scored = runs.filter((r) => r.outcome.kind !== "error");
  const mean = meanTokens(scored);
  const refs = meta.refs.map((ref) => ref.name);
  return [
    `# Eval report: ${meta.cli}`,
    "",
    `- Suite: ${meta.suite}`,
    `- CLI: ${meta.cli}`,
    `- Model: ${meta.model}`,
    `- Claude Code: ${meta.version ?? "unknown"}`,
    `- Refs: ${meta.refs.map(refLine).join(", ")}`,
    `- Repeats: ${meta.repeats}`,
    `- Started: ${meta.startedAt.toISOString()}`,
    `- Scored runs: ${scored.length}`,
    `- Mean tokens per run: input ${mean.input}, cache writes ${mean.cacheWrites}, cache reads ${mean.cacheReads}, output ${mean.output}`,
    "",
    "Passed counts runs scored; an error, such as a rate limit, is left out of it and counted apart. Recorded is what a task notes from the run's Bash calls, never scored, counted over the scored runs it applies to. The example todo CLI's tasks record whether task 1 followed a cursor (paged), whether task 6's dry run of todo 5 ran (previewed), and whether tasks 3 and 11 ran a dry run of the same todo before the confirmed `todo remove` (dry run first).",
    "",
    "## Tasks",
    "",
    "| Task | Ref | Mode | Passed | Errors | Bash calls | Read calls | Tokens | Recorded |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...taskRows(runs, refs),
    "",
    "## Gate",
    "",
    `A task passes the gate when it completes in at least ${GATE_PASSED} of ${GATE_RUNS} runs: at least that share of its scored runs, and at least ${GATE_RUNS} of them.`,
    "",
    "| Task | Ref | Mode | Passed | Gate |",
    "| --- | --- | --- | --- | --- |",
    ...gateRows(runs, refs),
    "",
    "## Tasks passed per repeat",
    "",
    ...repeatTable(runs, refs, meta.repeats),
    "",
    "## Comparison",
    "",
    ...comparison(runs, refs, meta.repeats),
    "",
    "## Runs",
    "",
    "| Task | Ref | Mode | Repeat | Outcome | Reason | Bash | Read | Input | Cache writes | Cache reads | Output | Recorded |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...runRows(runs),
    "",
  ].join("\n");
}

const COLLISION = "EEXIST";
const UNSAFE_IN_NAME = /[^A-Za-z0-9._-]+/g;
const MAX_NAME_BYTES = 255;
const MAX_COPIES = 9_999;
const HASH_CHARS = 8;
const LONGEST_SUFFIX = `-${MAX_COPIES}.md`;
const MAX_STEM_BYTES = MAX_NAME_BYTES - LONGEST_SUFFIX.length;

const fileWord = (ref: string): string => ref.replaceAll(UNSAFE_IN_NAME, "_");

const dateOf = (startedAt: Date): string => startedAt.toISOString().slice(0, 10);

/** The name of a batch's report before its `.md` or copy suffix: its date and refs. */
export function batchStem(startedAt: Date, refs: readonly RefMeta[]): string {
  const full = `${dateOf(startedAt)}-${refs.map((ref) => fileWord(ref.name)).join("-")}`;
  if (full.length <= MAX_STEM_BYTES) return full;
  const hash = createHash("sha256")
    .update(JSON.stringify(refs.map((ref) => ref.name)))
    .digest("hex")
    .slice(0, HASH_CHARS);
  return `${full.slice(0, MAX_STEM_BYTES - HASH_CHARS - 1)}-${hash}`;
}

export const probeStem = (startedAt: Date): string => `${dateOf(startedAt)}-probe`;

const nameOf = (stem: string, copy: number): string =>
  copy === 1 ? `${stem}.md` : `${stem}-${copy}.md`;

const isCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

/** Creates and removes the longest name a report of `stem` may take, so a folder that cannot hold it fails first. */
export async function checkReportName(dir: string, stem: string): Promise<void> {
  const path = join(dir, nameOf(stem, MAX_COPIES));
  try {
    await writeFile(path, "", { flag: "wx" });
  } catch (error) {
    if (isCode(error, COLLISION)) return;
    throw error;
  }
  await unlink(path);
}

export async function writeReport(dir: string, stem: string, text: string): Promise<string> {
  for (let copy = 1; copy <= MAX_COPIES; copy += 1) {
    const path = join(dir, nameOf(stem, copy));
    try {
      await writeFile(path, text, { flag: "wx" });
      return path;
    } catch (error) {
      if (!isCode(error, COLLISION)) throw error;
    }
  }
  throw new Error(
    `Every report name from ${nameOf(stem, 1)} to ${nameOf(stem, MAX_COPIES)} is taken.`,
  );
}

export interface LatestTokens {
  readonly file: string;
  readonly perRun: Tokens;
}

/** The mean tokens per run of the report of `suite` in `dir` that started last with a scored run. */
export async function latestTokens(dir: string, suite: string): Promise<LatestTokens | null> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".md"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const reports = await Promise.all(
    names.map(async (file) => {
      const text = await readFile(join(dir, file), "utf8");
      const started = STARTED.exec(text)?.[1];
      const mean = MEAN_TOKENS.exec(text);
      const scored = Number(SCORED.exec(text)?.[1] ?? 0);
      const sameSuite = (SUITE.exec(text)?.[1] ?? TODO_SUITE) === suite;
      if (!sameSuite || started === undefined || mean === null || scored === 0) return null;
      const [, input, cacheWrites, cacheReads, output] = mean.map(Number);
      return {
        file,
        started,
        perRun: {
          input: input ?? 0,
          cacheWrites: cacheWrites ?? 0,
          cacheReads: cacheReads ?? 0,
          output: output ?? 0,
        },
      };
    }),
  );
  const latest = reports
    .filter((r) => r !== null)
    .toSorted((a, b) => b.started.localeCompare(a.started))[0];
  return latest ? { file: latest.file, perRun: latest.perRun } : null;
}
