import type { Mode, RunRecord } from "./batch.ts";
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
): number[] =>
  Array.from(
    { length: repeats },
    (_, i) =>
      runs.filter(
        (r) =>
          r.ref === ref && r.mode === mode && r.repeat === i + 1 && r.outcome.kind === "passed",
      ).length,
  );

export function comparisonRows({ refs, repeats, runs }: CompareInput): string[] {
  const [a, ...others] = refs;
  if (a === undefined) return [];
  const row = (cells: readonly (string | number)[]) => `| ${cells.join(" | ")} |`;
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
        return row([
          task,
          mode,
          `${b} vs ${a}`,
          name,
          `${shown(bRange)} vs ${shown(aRange)}`,
          verdict(b, bRange, a, aRange, "lower"),
        ]);
      });
    }),
  );
  const modes = [...new Set(runs.map((r) => r.mode))];
  const completion = modes.flatMap((mode) =>
    others.map((b) => {
      const bRange = rangeOf(passedPerRepeat(runs, b, mode, repeats));
      const aRange = rangeOf(passedPerRepeat(runs, a, mode, repeats));
      const judged = verdict(b, bRange, a, aRange, "higher");
      const beaten = judged.includes(" beats ");
      const note =
        beaten && repeats < ADR_REPEATS
          ? `${judged}; ${repeats} repeats: not enough alone for an ADR, which needs ${ADR_REPEATS}`
          : judged;
      return row([
        "all",
        mode,
        `${b} vs ${a}`,
        "tasks passed per repeat",
        `${shown(bRange)} vs ${shown(aRange)}`,
        note,
      ]);
    }),
  );
  return [...perTask, ...completion];
}
