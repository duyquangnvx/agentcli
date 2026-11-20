import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Mode, RunRecord } from "./batch.ts";
import { ADR_REPEATS, comparisonRows, passedPerRepeat } from "./compare.ts";
import { type Tokens, totalOf } from "./tokens.ts";

export interface RefMeta {
  readonly name: string;
  readonly commit: string | null;
}

export interface ReportMeta {
  readonly model: string;
  readonly version: string | null;
  readonly refs: readonly RefMeta[];
  readonly repeats: number;
  readonly startedAt: Date;
}

const STARTED = /^- Started: (\S+)$/m;
const SCORED = /^- Scored runs: (\d+)$/m;
const MEAN_TOKENS =
  /^- Mean tokens per run: input (\d+), cache writes (\d+), cache reads (\d+), output (\d+)$/m;

const range = (values: readonly number[]): string =>
  values.length === 0 ? "–" : `${Math.min(...values)}–${Math.max(...values)}`;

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

const groupKey = (r: RunRecord): string => `${r.task}\u0000${r.ref}\u0000${r.mode}`;

function taskRows(runs: readonly RunRecord[], refs: readonly string[]): string[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of runs) groups.set(groupKey(r), [...(groups.get(groupKey(r)) ?? []), r]);
  const sideBySide = (x: RunRecord, y: RunRecord) =>
    x.task - y.task || x.mode.localeCompare(y.mode) || refs.indexOf(x.ref) - refs.indexOf(y.ref);
  const ordered = [...groups.values()].toSorted((x, y) =>
    x[0] !== undefined && y[0] !== undefined ? sideBySide(x[0], y[0]) : 0,
  );
  return ordered.flatMap((group) => {
    const first = group[0];
    if (first === undefined) return [];
    const scored = group.filter((r) => r.outcome.kind !== "error");
    const passed = scored.filter((r) => r.outcome.kind === "passed").length;
    const errors = group.length - scored.length;
    return [
      `| ${first.task} | ${first.ref} | ${first.mode} | ${passed}/${scored.length} | ${errors} | ${range(scored.map((r) => r.bash))} | ${range(scored.map((r) => r.read))} | ${range(scored.map((r) => totalOf(r.tokens)))} |`,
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
  const modes = [...new Set(runs.map((r) => r.mode))];
  const columns: Column[] = refs.flatMap((ref) => modes.map((mode) => ({ ref, mode })));
  const counts = columns.map(({ ref, mode }) => passedPerRepeat(runs, ref, mode, repeats));
  return [
    `| Repeat | ${columns.map((c) => `${c.ref}, ${c.mode}`).join(" | ")} |`,
    `| --- |${" --- |".repeat(columns.length)}`,
    ...Array.from(
      { length: repeats },
      (_, i) => `| ${i + 1} | ${counts.map((column) => column[i] ?? 0).join(" | ")} |`,
    ),
  ];
}

const refLine = (ref: RefMeta): string =>
  ref.commit === null ? ref.name : `${ref.name} (${ref.commit})`;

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
    const reason = r.outcome.kind === "passed" ? "" : r.outcome.reason.replaceAll("|", "\\|");
    const t = r.tokens;
    return `| ${r.task} | ${r.ref} | ${r.mode} | ${r.repeat} | ${r.outcome.kind} | ${reason} | ${r.bash} | ${r.read} | ${t.input} | ${t.cacheWrites} | ${t.cacheReads} | ${t.output} |`;
  });
}

export function renderReport(meta: ReportMeta, runs: readonly RunRecord[]): string {
  const scored = runs.filter((r) => r.outcome.kind !== "error");
  const mean = meanTokens(scored);
  const refs = meta.refs.map((ref) => ref.name);
  return [
    "# Eval report",
    "",
    `- Model: ${meta.model}`,
    `- Claude Code: ${meta.version ?? "unknown"}`,
    `- Refs: ${meta.refs.map(refLine).join(", ")}`,
    `- Repeats: ${meta.repeats}`,
    `- Started: ${meta.startedAt.toISOString()}`,
    `- Scored runs: ${scored.length}`,
    `- Mean tokens per run: input ${mean.input}, cache writes ${mean.cacheWrites}, cache reads ${mean.cacheReads}, output ${mean.output}`,
    "",
    "Passed counts runs scored; an error, such as a rate limit, is left out of it and counted apart.",
    "",
    "## Tasks",
    "",
    "| Task | Ref | Mode | Passed | Errors | Bash calls | Read calls | Tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...taskRows(runs, refs),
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
    "| Task | Ref | Mode | Repeat | Outcome | Reason | Bash | Read | Input | Cache writes | Cache reads | Output |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...runRows(runs),
    "",
  ].join("\n");
}

const COLLISION = "EEXIST";
const UNSAFE_IN_NAME = /[^A-Za-z0-9._-]+/g;

const fileWord = (ref: string): string => ref.replaceAll(UNSAFE_IN_NAME, "_");

export async function writeReport(dir: string, meta: ReportMeta, text: string): Promise<string> {
  const stem = `${meta.startedAt.toISOString().slice(0, 10)}-${meta.refs.map((ref) => fileWord(ref.name)).join("-")}`;
  for (let n = 1; ; n += 1) {
    const path = join(dir, n === 1 ? `${stem}.md` : `${stem}-${n}.md`);
    try {
      await writeFile(path, text, { flag: "wx" });
      return path;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === COLLISION)) throw error;
    }
  }
}

export interface LatestTokens {
  readonly file: string;
  readonly perRun: Tokens;
}

export async function latestTokens(dir: string): Promise<LatestTokens | null> {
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
      if (started === undefined || mean === null || scored === 0) return null;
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
