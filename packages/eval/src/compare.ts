import type { Mode, RunRecord } from "./batch.ts";
import { tableRow } from "./markdown.ts";
import { totalOf } from "./tokens.ts";

export const ADR_REPEATS = 10;

interface Range {
  readonly min: number;
  readonly max: number;
}

const rangeOf = (values: readonly number[]): Range | null =>
  values.length === 0 ? null : { min: Math.min(...values), max: Math.max(...values) };

const shown = (range: Range | null): string => (range === null ? "–" : `${range.min}–${range.max}`);

type Better = "lower" | "higher";

function verdict(
  b: string,
  bRange: Range | null,
  a: string,
  aRange: Range | null,
  better: Better,
): string {
  if (bRange === null || aRange === null) return "no verdict: no scored runs";
  const bBelow = bRange.max < aRange.min;
  const aBelow = aRange.max < bRange.min;
  if (!bBelow && !aBelow) return "no verdict: ranges overlap";
  const bWins = better === "lower" ? bBelow : aBelow;
  return bWins ? `${b} beats ${a}` : `${a} beats ${b}`;
}

const scored = (runs: readonly RunRecord[]) => runs.filter((r) => r.outcome.kind !== "error");

const callsOf = (r: RunRecord): number => r.bash + r.read;

export interface CompareInput {
  readonly refs: readonly string[];
  readonly repeats: number;
  readonly runs: readonly RunRecord[];
}

function taskModes(runs: readonly RunRecord[]): { task: number; mode: Mode }[] {
  const seen = new Map<string, { task: number; mode: Mode }>();
  for (const r of runs) seen.set(`${r.task}\u0000${r.mode}`, { task: r.task, mode: r.mode });
  return [...seen.values()].toSorted((x, y) => x.task - y.task || x.mode.localeCompare(y.mode));
}

export const passedPerRepeat = (
  runs: readonly RunRecord[],
  ref: string,
  mode: Mode,
  repeats: number,
): number[] => Array.from({ length: repeats }, (_, i) => passedIn(runs, ref, mode, i + 1).length);

const runsIn = (runs: readonly RunRecord[], ref: string, mode: Mode, repeat: number) =>
  runs.filter((r) => r.ref === ref && r.mode === mode && r.repeat === repeat);

const passedIn = (runs: readonly RunRecord[], ref: string, mode: Mode, repeat: number) =>
  runsIn(runs, ref, mode, repeat).filter((r) => r.outcome.kind === "passed");

const scoredTasks = (runs: readonly RunRecord[], ref: string, mode: Mode, repeat: number) =>
  scored(runsIn(runs, ref, mode, repeat))
    .map((r) => r.task)
    .toSorted((x, y) => x - y)
    .join(",");

function comparableRepeats(
  runs: readonly RunRecord[],
  a: string,
  b: string,
  mode: Mode,
  repeats: number,
): number[] {
  return Array.from({ length: repeats }, (_, i) => i + 1).filter((repeat) => {
    const tasks = scoredTasks(runs, a, mode, repeat);
    return tasks !== "" && tasks === scoredTasks(runs, b, mode, repeat);
  });
}

const missingMode = (
  runs: readonly RunRecord[],
  mode: Mode,
  sides: readonly string[],
): string | null => {
  const missing = sides.find((ref) => !runs.some((r) => r.ref === ref && r.mode === mode));
  return missing === undefined ? null : `no verdict: ${missing} has no ${mode} runs`;
};

export function comparisonRows({ refs, repeats, runs }: CompareInput): string[] {
  const [a, ...others] = refs;
  if (a === undefined) return [];
  const perTask = taskModes(runs).flatMap(({ task, mode }) =>
    others.flatMap((b) => {
      const of = (ref: string) =>
        scored(runs.filter((r) => r.task === task && r.mode === mode && r.ref === ref));
      const measures = [
        { name: "calls", value: callsOf },
        { name: "tokens", value: (r: RunRecord) => totalOf(r.tokens) },
      ];
      return measures.map(({ name, value }) => {
        const bRange = rangeOf(of(b).map(value));
        const aRange = rangeOf(of(a).map(value));
        return tableRow([
          task,
          mode,
          `${b} vs ${a}`,
          name,
          `${shown(bRange)} vs ${shown(aRange)}`,
          missingMode(runs, mode, [b, a]) ?? verdict(b, bRange, a, aRange, "lower"),
        ]);
      });
    }),
  );
  const modes = [...new Set(runs.map((r) => r.mode))].toSorted();
  const completion = modes.flatMap((mode) =>
    others.map((b) => {
      const compared = comparableRepeats(runs, a, b, mode, repeats);
      const passedOf = (ref: string) =>
        compared.map((repeat) => passedIn(runs, ref, mode, repeat).length);
      const bRange = rangeOf(passedOf(b));
      const aRange = rangeOf(passedOf(a));
      const judged =
        missingMode(runs, mode, [b, a]) ??
        (compared.length === 0
          ? "no verdict: no repeat scored the same tasks on both refs"
          : verdict(b, bRange, a, aRange, "higher"));
      const note =
        judged.includes(" beats ") && compared.length < ADR_REPEATS
          ? `${judged}; ${compared.length} repeats compared: not enough alone for an ADR, which needs ${ADR_REPEATS}`
          : judged;
      return tableRow([
        "all",
        mode,
        `${b} vs ${a}`,
        "tasks passed per repeat",
        `${shown(bRange)} vs ${shown(aRange)} over ${compared.length} repeats`,
        note,
      ]);
    }),
  );
  return [...perTask, ...completion];
}
