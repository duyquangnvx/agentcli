import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import type { Outcome, RunRecord } from "../src/batch.ts";
import { type ReportMeta, renderReport, writeReport } from "../src/report.ts";

const STARTED = new Date("2026-11-20T09:00:00.000Z");

const meta = (refs: readonly string[], repeats: number): ReportMeta => ({
  model: "claude-opus-5-5",
  version: "9.9.9",
  refs: refs.map((name) => ({ name, commit: `${name}0000000000` })),
  repeats,
  startedAt: STARTED,
});

interface Shape {
  readonly ref: string;
  readonly repeat: number;
  readonly task?: number;
  readonly outcome?: Outcome["kind"];
  readonly bash?: number;
  readonly read?: number;
  readonly tokens?: number;
}

const outcomeOf = (kind: Outcome["kind"]): Outcome =>
  kind === "passed" ? { kind } : { kind, reason: kind === "error" ? "rate-limit" : "wrong" };

const record = (shape: Shape): RunRecord => ({
  task: shape.task ?? 2,
  ref: shape.ref,
  mode: "without-skill",
  repeat: shape.repeat,
  outcome: outcomeOf(shape.outcome ?? "passed"),
  bash: shape.bash ?? 1,
  read: shape.read ?? 0,
  tokens: { input: 0, cacheWrites: 0, cacheReads: shape.tokens ?? 1000, output: 0 },
  version: "9.9.9",
});

const comparison = (report: string): string => report.split("## Comparison")[1] ?? "";

test("B beats A on calls only where the task's call ranges do not overlap", () => {
  const apart = renderReport(meta(["main", "dev"], 2), [
    record({ ref: "main", repeat: 1, bash: 5, read: 1 }),
    record({ ref: "main", repeat: 2, bash: 4, read: 1 }),
    record({ ref: "dev", repeat: 1, bash: 2, read: 1 }),
    record({ ref: "dev", repeat: 2, bash: 3, read: 1 }),
  ]);
  expect(comparison(apart)).toContain(
    "| 2 | without-skill | dev vs main | calls | 3–4 vs 5–6 | dev beats main |",
  );
  const overlapping = renderReport(meta(["main", "dev"], 2), [
    record({ ref: "main", repeat: 1, bash: 5 }),
    record({ ref: "main", repeat: 2, bash: 3 }),
    record({ ref: "dev", repeat: 1, bash: 2 }),
    record({ ref: "dev", repeat: 2, bash: 3 }),
  ]);
  expect(comparison(overlapping)).toContain(
    "| 2 | without-skill | dev vs main | calls | 2–3 vs 3–5 | no verdict: ranges overlap |",
  );
});

test("B beats A on tokens only where the task's token ranges do not overlap", () => {
  const report = renderReport(meta(["main", "dev"], 2), [
    record({ ref: "main", repeat: 1, tokens: 900 }),
    record({ ref: "main", repeat: 2, tokens: 1000 }),
    record({ ref: "dev", repeat: 1, tokens: 1200 }),
    record({ ref: "dev", repeat: 2, tokens: 1100 }),
  ]);
  expect(comparison(report)).toContain(
    "| 2 | without-skill | dev vs main | tokens | 1100–1200 vs 900–1000 | main beats dev |",
  );
});

test("B beats A on completion only where the per-repeat passed counts do not overlap, and with fewer than 10 repeats it is not enough for an ADR", () => {
  const runs = (repeats: number, devPasses: boolean) =>
    Array.from({ length: repeats }, (_, i) => [
      record({ ref: "main", repeat: i + 1, task: 2, outcome: "failed" }),
      record({ ref: "main", repeat: i + 1, task: 3, outcome: i === 0 ? "passed" : "failed" }),
      record({ ref: "dev", repeat: i + 1, task: 2, outcome: devPasses ? "passed" : "failed" }),
      record({ ref: "dev", repeat: i + 1, task: 3, outcome: "passed" }),
    ]).flat();
  const five = renderReport(meta(["main", "dev"], 5), runs(5, true));
  expect(comparison(five)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 2–2 vs 0–1 | dev beats main; 5 repeats: not enough alone for an ADR, which needs 10 |",
  );
  const ten = renderReport(meta(["main", "dev"], 10), runs(10, true));
  expect(comparison(ten)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 2–2 vs 0–1 | dev beats main |",
  );
  const overlapping = renderReport(meta(["main", "dev"], 5), runs(5, false));
  expect(comparison(overlapping)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 1–1 vs 0–1 | no verdict: ranges overlap |",
  );
});

test("with more than two refs, each later ref is judged against the first", () => {
  const report = renderReport(meta(["main", "dev", "next"], 1), [
    record({ ref: "main", repeat: 1, bash: 5 }),
    record({ ref: "dev", repeat: 1, bash: 3 }),
    record({ ref: "next", repeat: 1, bash: 7 }),
  ]);
  expect(comparison(report)).toContain(
    "| 2 | without-skill | dev vs main | calls | 3–3 vs 5–5 | dev beats main |",
  );
  expect(comparison(report)).toContain(
    "| 2 | without-skill | next vs main | calls | 7–7 vs 5–5 | main beats next |",
  );
  expect(comparison(report)).not.toContain("next vs dev");
});

test("the Tasks table puts each task's refs side by side, in the order the refs were given", () => {
  const report = renderReport(meta(["main", "dev"], 1), [
    record({ ref: "main", repeat: 1, task: 3 }),
    record({ ref: "main", repeat: 1, task: 2 }),
    record({ ref: "dev", repeat: 1, task: 3 }),
    record({ ref: "dev", repeat: 1, task: 2 }),
  ]);
  const tasks = report.split("## Tasks\n")[1]?.split("##")[0] ?? "";
  const rows = tasks.split("\n").filter((line) => /^\| [23] \| (main|dev) \|/.test(line));
  expect(rows.map((line) => line.split(" | ").slice(0, 2).join(" | "))).toEqual([
    "| 2 | main",
    "| 2 | dev",
    "| 3 | main",
    "| 3 | dev",
  ]);
  expect(report).toContain("| Repeat | main, without-skill | dev, without-skill |");
});

test("an error run is left out of the ranges compared", () => {
  const report = renderReport(meta(["main", "dev"], 2), [
    record({ ref: "main", repeat: 1, bash: 5 }),
    record({ ref: "main", repeat: 2, bash: 0, outcome: "error" }),
    record({ ref: "dev", repeat: 1, bash: 2 }),
    record({ ref: "dev", repeat: 2, outcome: "error" }),
  ]);
  expect(comparison(report)).toContain("| dev vs main | calls | 2–2 vs 5–5 | dev beats main |");
  const allErrors = renderReport(meta(["main", "dev"], 1), [
    record({ ref: "main", repeat: 1 }),
    record({ ref: "dev", repeat: 1, outcome: "error" }),
  ]);
  expect(comparison(allErrors)).toContain(
    "| dev vs main | calls | – vs 1–1 | no verdict: no scored runs |",
  );
});

test("one ref has nothing to compare", () => {
  const report = renderReport(meta(["main"], 1), [record({ ref: "main", repeat: 1 })]);
  expect(comparison(report)).toContain("One ref: nothing to compare.");
});

test("the report is named by its date and its refs, made safe for a file name", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eval-report-"));
  const path = await writeReport(dir, meta(["main", "feature/x y", "v1.0"], 1), "# Eval report\n");
  expect(basename(path)).toBe("2026-11-20-main-feature_x_y-v1.0.md");
  const again = await writeReport(dir, meta(["main", "feature/x y", "v1.0"], 1), "# Eval report\n");
  expect(basename(again)).toBe("2026-11-20-main-feature_x_y-v1.0-2.md");
});
