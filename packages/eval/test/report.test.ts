import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { expect, test } from "vitest";

import type { Mode, Outcome, RunRecord } from "../src/batch.ts";
import { batchStem, type ReportMeta, renderReport, writeReport } from "../src/report.ts";

const STARTED = new Date("2026-11-20T09:00:00.000Z");

const meta = (
  refs: readonly string[],
  repeats: number,
  withoutSkill: readonly string[] = [],
): ReportMeta => ({
  suite: "packages/eval/test/fixtures/notes/eval.ts",
  cli: "notes",
  model: "claude-opus-5-5",
  version: "9.9.9",
  refs: refs.map((name) => ({
    name,
    commit: `${name}0000000000`,
    skill: !withoutSkill.includes(name),
  })),
  repeats,
  startedAt: STARTED,
});

const writeBatchReport = (dir: string, m: ReportMeta): Promise<string> =>
  writeReport(dir, batchStem(m.startedAt, m.refs), "# Eval report\n");

interface Shape {
  readonly ref: string;
  readonly repeat: number;
  readonly task?: number;
  readonly mode?: Mode;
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
  mode: shape.mode ?? "without-skill",
  repeat: shape.repeat,
  outcome: outcomeOf(shape.outcome ?? "passed"),
  bash: shape.bash ?? 1,
  read: shape.read ?? 0,
  tokens: { input: 0, cacheWrites: 0, cacheReads: shape.tokens ?? 1000, output: 0 },
  version: "9.9.9",
  recorded: null,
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
    "| all | without-skill | dev vs main | tasks passed per repeat | 2–2 vs 0–1 over 5 repeats | dev beats main; 5 repeats compared: not enough alone for an ADR, which needs 10 |",
  );
  const ten = renderReport(meta(["main", "dev"], 10), runs(10, true));
  expect(comparison(ten)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 2–2 vs 0–1 over 10 repeats | dev beats main |",
  );
  const overlapping = renderReport(meta(["main", "dev"], 5), runs(5, false));
  expect(comparison(overlapping)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 1–1 vs 0–1 over 5 repeats | no verdict: ranges overlap |",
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
  const path = await writeBatchReport(dir, meta(["main", "feature/x y", "v1.0"], 1));
  expect(basename(path)).toBe("2026-11-20-main-feature_x_y-v1.0.md");
  const again = await writeBatchReport(dir, meta(["main", "feature/x y", "v1.0"], 1));
  expect(basename(again)).toBe("2026-11-20-main-feature_x_y-v1.0-2.md");
});

test("completion is compared only over repeats where both refs scored the same tasks", () => {
  const limited = renderReport(
    meta(["main", "dev"], 3),
    [1, 2, 3].flatMap((repeat) => [
      record({ ref: "main", repeat, outcome: "error" }),
      record({ ref: "dev", repeat, outcome: "passed" }),
    ]),
  );
  expect(comparison(limited)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | – vs – over 0 repeats | no verdict: no repeat scored the same tasks on both refs |",
  );
  const tenWithOneUneven = renderReport(
    meta(["main", "dev"], 10),
    Array.from({ length: 10 }, (_, i) => i + 1).flatMap((repeat) => [
      record({ ref: "main", repeat, outcome: repeat === 10 ? "error" : "failed" }),
      record({ ref: "dev", repeat, outcome: "passed" }),
    ]),
  );
  expect(comparison(tenWithOneUneven)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 1–1 vs 0–0 over 9 repeats | dev beats main; 9 repeats compared: not enough alone for an ADR, which needs 10 |",
  );
});

test("a ref name holding a pipe is escaped in every table, so each row keeps its columns", () => {
  const report = renderReport(meta(["main", "feat|x"], 1), [
    record({ ref: "main", repeat: 1, bash: 5 }),
    record({ ref: "feat|x", repeat: 1, bash: 2 }),
  ]);
  expect(report).toContain("| 2 | feat\\|x | without-skill | 1/1 |");
  expect(report).toContain("| Repeat | main, without-skill | feat\\|x, without-skill |");
  expect(report).toContain("| 2 | feat\\|x | without-skill | 1 | passed |");
  expect(comparison(report)).toContain(
    "| 2 | without-skill | feat\\|x vs main | calls | 2–2 vs 5–5 | feat\\|x beats main |",
  );
});

test("a report name from long refs is capped at 255 bytes, keeping a readable prefix and a hash of the ordered refs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eval-report-"));
  const long = ["feature/".concat("a".repeat(200)), "feature/".concat("b".repeat(200))];
  const first = basename(await writeBatchReport(dir, meta(long, 1)));
  const again = basename(await writeBatchReport(dir, meta(long, 1)));
  const swapped = basename(await writeBatchReport(dir, meta(long.toReversed(), 1)));
  for (const name of [first, again, swapped]) {
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
  }
  expect(first).toMatch(/^2026-11-20-feature_a{200}-feature_b+-[0-9a-f]{8}\.md$/);
  expect(again).toBe(first.replace(/\.md$/, "-2.md"));
  expect(swapped.slice(-11)).not.toBe(first.slice(-11));
});

test("the report shows each task per mode, and compares refs only on the same task and mode", () => {
  const report = renderReport(meta(["main", "dev"], 1), [
    record({ ref: "main", repeat: 1, task: 9, mode: "with-skill", bash: 2 }),
    record({ ref: "main", repeat: 1, task: 9, mode: "without-skill", bash: 9, outcome: "failed" }),
    record({ ref: "dev", repeat: 1, task: 9, mode: "with-skill", bash: 1 }),
    record({ ref: "dev", repeat: 1, task: 9, mode: "without-skill", bash: 8, outcome: "failed" }),
  ]);
  expect(report).toContain(
    [
      "| 9 | main | with-skill | 1/1 | 0 | 2–2 | 0–0 | 1000–1000 | – |",
      "| 9 | dev | with-skill | 1/1 | 0 | 1–1 | 0–0 | 1000–1000 | – |",
      "| 9 | main | without-skill | 0/1 | 0 | 9–9 | 0–0 | 1000–1000 | – |",
      "| 9 | dev | without-skill | 0/1 | 0 | 8–8 | 0–0 | 1000–1000 | – |",
    ].join("\n"),
  );
  expect(report).toContain(
    "| Repeat | main, with-skill | main, without-skill | dev, with-skill | dev, without-skill |",
  );
  expect(comparison(report)).toContain(
    "| 9 | with-skill | dev vs main | calls | 1–1 vs 2–2 | dev beats main |",
  );
  expect(comparison(report)).toContain(
    "| 9 | without-skill | dev vs main | calls | 8–8 vs 9–9 | dev beats main |",
  );
  expect(comparison(report)).toContain(
    "| all | with-skill | dev vs main | tasks passed per repeat | 1–1 vs 1–1 over 1 repeats |",
  );
  expect(comparison(report)).toContain(
    "| all | without-skill | dev vs main | tasks passed per repeat | 0–0 vs 0–0 over 1 repeats |",
  );
});

test("a ref without the Skill is reported as without-skill only, with no with-skill column and no verdict in that mode", () => {
  const report = renderReport(meta(["main", "old"], 1, ["old"]), [
    record({ ref: "main", repeat: 1, task: 9, mode: "with-skill" }),
    record({ ref: "main", repeat: 1, task: 9, mode: "without-skill", outcome: "failed" }),
    record({ ref: "old", repeat: 1, task: 9, mode: "without-skill", outcome: "failed" }),
  ]);
  expect(report).toContain(
    "- Refs: main (main0000000000), old (old0000000000; no Skill: without-skill only)",
  );
  expect(report).toContain(
    "| Repeat | main, with-skill | main, without-skill | old, without-skill |",
  );
  expect(report).not.toContain("| 9 | old | with-skill |");
  expect(comparison(report)).toContain(
    "| 9 | with-skill | old vs main | calls | – vs 1–1 | no verdict: old has no with-skill runs |",
  );
  expect(comparison(report)).toContain(
    "| all | with-skill | old vs main | tasks passed per repeat | – vs – over 0 repeats | no verdict: old has no with-skill runs |",
  );
});

test("a task passes the gate when it completes in at least 4 of 5 scored runs, per ref and mode", () => {
  const runs = (task: number, outcomes: readonly Outcome["kind"][]) =>
    outcomes.map((outcome, i) => record({ ref: "main", repeat: i + 1, task, outcome }));
  const report = renderReport(meta(["main"], 5), [
    ...runs(1, ["passed", "passed", "failed", "passed", "passed"]),
    ...runs(2, ["passed", "failed", "failed", "passed", "passed"]),
    ...runs(3, ["passed", "passed", "error", "passed", "passed"]),
  ]);
  const gate = report.split("## Gate")[1]?.split("\n## ")[0] ?? "";
  expect(gate).toContain("| Task | Ref | Mode | Passed | Gate |");
  expect(gate).toContain("| 1 | main | without-skill | 4/5 | pass |");
  expect(gate).toContain("| 2 | main | without-skill | 3/5 | fail |");
  expect(gate).toContain("| 3 | main | without-skill | 4/4 | too few scored runs |");
});

test("the report's header names the suite and its CLI", () => {
  const report = renderReport(meta(["main"], 1), [record({ ref: "main", repeat: 1 })]);
  expect(report.split("\n").slice(0, 5)).toEqual([
    "# Eval report: notes",
    "",
    "- Suite: packages/eval/test/fixtures/notes/eval.ts",
    "- CLI: notes",
    "- Model: claude-opus-5-5",
  ]);
});

test("the Gate table judges each task, ref and mode apart, over all of its scored runs", () => {
  const outcomes = (passed: number, failed: number, errors: number): Outcome["kind"][] => [
    ...Array.from({ length: passed }, () => "passed" as const),
    ...Array.from({ length: failed }, () => "failed" as const),
    ...Array.from({ length: errors }, () => "error" as const),
  ];
  const runs = (ref: string, mode: Mode, kinds: readonly Outcome["kind"][]) =>
    kinds.map((outcome, i) => record({ ref, mode, repeat: i + 1, task: 1, outcome }));
  const report = renderReport(meta(["main", "dev"], 10), [
    ...runs("main", "with-skill", outcomes(8, 2, 0)),
    ...runs("main", "without-skill", outcomes(7, 3, 0)),
    ...runs("dev", "with-skill", outcomes(5, 1, 4)),
    ...runs("dev", "without-skill", outcomes(4, 0, 6)),
  ]);
  const gate = report.split("## Gate")[1]?.split("\n## ")[0] ?? "";
  const rows = gate.split("\n").filter((line) => line.startsWith("| 1 |"));
  expect(rows).toEqual([
    "| 1 | main | with-skill | 8/10 | pass |",
    "| 1 | dev | with-skill | 5/6 | pass |",
    "| 1 | main | without-skill | 7/10 | fail |",
    "| 1 | dev | without-skill | 4/4 | too few scored runs |",
  ]);
});
