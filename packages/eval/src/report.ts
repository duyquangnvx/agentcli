import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunRecord } from "./batch.ts";
import { type Tokens, totalOf } from "./tokens.ts";

export interface ReportMeta {
  readonly model: string;
  readonly version: string | null;
  readonly refs: readonly string[];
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

function taskRows(runs: readonly RunRecord[]): string[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of runs) groups.set(groupKey(r), [...(groups.get(groupKey(r)) ?? []), r]);
  return [...groups.values()].flatMap((group) => {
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

function repeatRows(runs: readonly RunRecord[], repeats: number): string[] {
  return Array.from({ length: repeats }, (_, i) => i + 1).map((repeat) => {
    const passed = runs.filter((r) => r.repeat === repeat && r.outcome.kind === "passed").length;
    return `| ${repeat} | ${passed} |`;
  });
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
  return [
    "# Eval report",
    "",
    `- Model: ${meta.model}`,
    `- Claude Code: ${meta.version ?? "unknown"}`,
    `- Refs: ${meta.refs.join(", ")}`,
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
    ...taskRows(runs),
    "",
    "## Tasks passed per repeat",
    "",
    "| Repeat | Tasks passed |",
    "| --- | --- |",
    ...repeatRows(runs, meta.repeats),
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

export async function writeReport(dir: string, meta: ReportMeta, text: string): Promise<string> {
  const stem = `${meta.startedAt.toISOString().slice(0, 10)}-${meta.refs.join("-")}`;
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
