import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { expect, test } from "vitest";

import { cli } from "../src/cli.ts";
import {
  batch,
  eventually,
  FIXTURE,
  isRunning,
  PROMPT,
  TEST_TIMEOUT_MS,
  TOKEN,
  whenHanging,
} from "./eval-batch.ts";
import { FAKE_VERSION, type FakeClaude, type Logged } from "./fake-claude.ts";

const ends = async (fake: FakeClaude) => (await fake.log()).filter((e) => e.event === "end");

const EXAMPLE = new URL("../../../examples/todo/", import.meta.url);

const mostAlive = (log: readonly Logged[]): number => {
  let alive = 0;
  let most = 0;
  for (const entry of log.toSorted((a, b) => (a as { at: number }).at - (b as { at: number }).at)) {
    if (entry.event === "start") alive += 1;
    if (entry.event === "end") alive -= 1;
    most = Math.max(most, alive);
  }
  return most;
};

test(
  "--runs 5 --task 2 runs task 2 five times and reports k/5, min–max calls and tokens, the model and the Claude Code version",
  async () => {
    const { fake, result, report } = await batch(
      ["pass", "pass", "fail", "pass", "pass"],
      ["--task", "2", "--mode", "without-skill", "--runs", "5", "--parallel", "1"],
    );
    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({ runs: 5, passed: 4, failed: 1, errors: 0 });
    expect(await fake.started()).toHaveLength(5);
    expect(report).toContain("- Model: claude-opus-5-5");
    expect(report).toContain(`- Claude Code: ${FAKE_VERSION}`);
    expect(report).toContain("- Refs: checkout");
    expect(report).toContain("- Repeats: 5");
    // Run n makes n Bash calls and one Read, and its result's usage totals 11,150 × n tokens.
    expect(report).toContain(
      "| 2 | checkout | without-skill | 4/5 | 0 | 1–5 | 1–1 | 11150–55750 |",
    );
    expect(report).toMatch(
      /\| Repeat \| checkout, without-skill \|\n.*\n\| 1 \| 1 \|\n\| 2 \| 1 \|\n\| 3 \| 0 \|\n\| 4 \| 1 \|\n\| 5 \| 1 \|/,
    );
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run's tokens are its result's usage, never the assistant messages' usage added on top",
  async () => {
    const { report } = await batch(
      ["pass"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
    );
    expect(report).toContain(
      "| 2 | checkout | without-skill | 1 | passed |  | 1 | 1 | 100 | 1000 | 10000 | 50 |",
    );
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run whose final store fails the predicate counts as failed, with the predicate's reason",
  async () => {
    const { result, report } = await batch(
      ["fail"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 1, errors: 0 });
    expect(report).toContain('| failed | "File taxes" is not done |');
  },
  TEST_TIMEOUT_MS,
);

test(
  "each run gets the isolation flags, the model and the task's prompt",
  async () => {
    const { fake } = await batch(
      ["pass"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--runs",
        "2",
        "--model",
        "claude-sonnet-5-5",
      ],
    );
    const started = await fake.started();
    expect(started).toHaveLength(2);
    for (const run of started) {
      expect(run.argv).toEqual([
        "-p",
        "--verbose",
        "--output-format",
        "stream-json",
        "--model",
        "claude-sonnet-5-5",
        "--tools",
        "Bash,Read,Skill",
        "--allowedTools",
        "Bash,Read,Skill",
        "--strict-mcp-config",
        "--setting-sources",
        "project",
        PROMPT,
      ]);
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "the model defaults to claude-opus-5-5",
  async () => {
    const { fake } = await batch(
      ["pass"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
    );
    const [run] = await fake.started();
    expect(run?.argv.slice(4, 6)).toEqual(["--model", "claude-opus-5-5"]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "each run has its own temporary folder holding its cwd, a separate HOME and its own copy of the fixture, removed afterwards",
  async () => {
    const { fake } = await batch(
      ["pass"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "3", "--runs", "3"],
      {
        holdMs: 200,
      },
    );
    const started = await fake.started();
    const fixture = await readFile(FIXTURE, "utf8");
    expect(new Set(started.map((r) => r.cwd)).size).toBe(3);
    expect(new Set(started.map((r) => r.env.TODO_FILE)).size).toBe(3);
    for (const run of started) {
      expect(run.cwd).toContain("agentcli-eval-");
      // Claude Code collects no project Skills in a cwd equal to HOME, so HOME is a sibling of the cwd.
      expect(run.env.HOME).toBe(join(dirname(run.cwd), "home"));
      expect(existsSync(run.env.HOME ?? "")).toBe(false);
      expect(run.store).toBe(fixture);
      expect(run.files).toEqual([]);
      expect(existsSync(run.cwd)).toBe(false);
      expect(existsSync(run.env.TODO_FILE ?? "")).toBe(false);
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "the token reaches each run's env and never stdout, stderr or the report",
  async () => {
    const { fake, result, report } = await batch(
      ["pass", "rateLimit"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "2", "--runs", "2"],
    );
    for (const run of await fake.started()) {
      expect(run.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
      // macOS adds __CF_USER_TEXT_ENCODING to every process's environment.
      const keys = Object.keys(run.env).filter((key) => !key.startsWith("__CF_"));
      expect(keys.toSorted()).toEqual([
        "CLAUDE_CODE_OAUTH_TOKEN",
        "HOME",
        "NO_UPDATE_NOTIFIER",
        "PATH",
        "TODO_FILE",
      ]);
    }
    expect(result.stdout).not.toContain(TOKEN);
    expect(result.stderr).not.toContain(TOKEN);
    expect(report).not.toContain(TOKEN);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run whose init event lists a tool beyond Bash and Read, an MCP server or the todo Skill is killed at once as an error",
  async () => {
    const { fake, result, report } = await batch(
      ["extraTool", "mcp", "todoSkill"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "3",
        "--runs",
        "3",
        "--parallel",
        "1",
      ],
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 0, errors: 3 });
    expect(report).toContain("| error | init-tools |");
    expect(report).toContain("| error | init-mcp |");
    expect(report).toContain("| error | init-skill |");
    expect(await ends(fake)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run whose result is an error is an error, never scored, though its store passes",
  async () => {
    const { result, report } = await batch(
      ["errorResult"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 0, errors: 1 });
    expect(report).toContain("| error | result-error |");
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run whose result succeeded but whose process then exits non-zero or dies by a signal is an error, never scored",
  async () => {
    const { result, report } = await batch(
      ["passExit", "passKilled"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--runs",
        "2",
        "--parallel",
        "1",
      ],
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 0, errors: 2 });
    expect(report).toContain("| error | exit-1 |");
    expect(report).toContain("| error | signal-SIGKILL |");
  },
  TEST_TIMEOUT_MS,
);

test(
  "a token a run echoes in its version, stderr or result text appears in no output, log or report",
  async () => {
    const { result, report } = await batch(
      ["leak", "leakResult"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--runs",
        "2",
        "--parallel",
        "1",
      ],
    );
    expect(result.data).toMatchObject({ passed: 1, errors: 1 });
    expect(report).toContain("| error | no-result |");
    expect(report).toContain(`- Claude Code: ${FAKE_VERSION}`);
    for (const text of [result.stdout, result.stderr, report]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("sk-ant-");
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run stopped by a rate limit is an error, counted in the report and left out of the pass rate",
  async () => {
    const { result, report } = await batch(
      ["pass", "rateLimit", "pass"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "3",
        "--runs",
        "3",
        "--parallel",
        "1",
      ],
    );
    expect(result.data).toMatchObject({ passed: 2, failed: 0, errors: 1 });
    expect(report).toContain("| 2 | checkout | without-skill | 2/2 | 1 |");
    expect(report).toContain("| error | rate-limit |");
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run past RUN_TIMEOUT_MS has its whole process tree killed, detached groups too, and fails with reason timeout",
  async () => {
    const { fake, result, report } = await batch(
      ["hang"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
      {
        clock: (fake) => ({
          now: () => Date.now(),
          sleep: (_ms, signal) => whenHanging(fake, 1, signal),
        }),
      },
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 1, errors: 0 });
    expect(report).toContain("| failed | timeout |");
    const [run] = await fake.hanging();
    expect(run && [isRunning(run.child), isRunning(run.grandchild)]).toEqual([false, false]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a cancelled batch starts no queued run, kills and removes the runs in flight, and writes no report",
  async () => {
    const abort = new AbortController();
    let watched: Promise<void> = Promise.resolve();
    const { fake, result, results } = await batch(
      ["hang"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "4",
        "--runs",
        "4",
        "--parallel",
        "2",
      ],
      {
        signal: (fake) => {
          watched = whenHanging(fake, 2).then(() => abort.abort("SIGINT"));
          return abort.signal;
        },
      },
    );
    await watched;
    expect(result.exitCode).not.toBe(0);
    const started = await fake.started();
    expect(started).toHaveLength(2);
    await eventually(
      async () =>
        (await fake.hanging()).every((r) => !isRunning(r.child) && !isRunning(r.grandchild)) &&
        started.every((r) => !existsSync(r.cwd)),
      "the runs in flight are killed and removed",
    );
    expect(await readdir(results)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

const CANCEL_ANSWER_MS = 1_500;

test(
  "a cancelled batch fails BATCH_CANCELLED within 1.5 s of the signal, killing a claude that ignores SIGTERM and its detached group",
  async () => {
    const abort = new AbortController();
    let abortedAt = Number.POSITIVE_INFINITY;
    let watched: Promise<void> = Promise.resolve();
    const { fake, result } = await batch(
      ["hangDeaf"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
      {
        signal: (fake) => {
          watched = whenHanging(fake, 1).then(() => {
            abortedAt = performance.now();
            abort.abort("SIGINT");
          });
          return abort.signal;
        },
      },
    );
    const answeredMs = performance.now() - abortedAt;
    await watched;
    expect(result.error?.code).toBe("BATCH_CANCELLED");
    expect(answeredMs).toBeLessThanOrEqual(CANCEL_ANSWER_MS);
    const [run] = await fake.hanging();
    expect(run && [isRunning(run.child), isRunning(run.grandchild)]).toEqual([false, false]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a cancelled batch fails BATCH_CANCELLED within 1.5 s even when a process no kill reaches holds claude's output open",
  async () => {
    const abort = new AbortController();
    let abortedAt = Number.POSITIVE_INFINITY;
    let watched: Promise<void> = Promise.resolve();
    const { fake, result } = await batch(
      ["hangOrphan"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
      {
        signal: (fake) => {
          watched = whenHanging(fake, 1).then(() => {
            abortedAt = performance.now();
            abort.abort("SIGINT");
          });
          return abort.signal;
        },
      },
    );
    const answeredMs = performance.now() - abortedAt;
    await watched;
    const [run] = await fake.hanging();
    if (run !== undefined && isRunning(run.child)) process.kill(run.child, "SIGKILL");
    expect(result.error?.code).toBe("BATCH_CANCELLED");
    expect(answeredMs).toBeLessThanOrEqual(CANCEL_ANSWER_MS);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run whose store the task cannot read is an error, score-threw, and the batch goes on to write its report",
  async () => {
    const { result, report } = await batch(
      ["breakStore", "pass"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--runs",
        "2",
        "--parallel",
        "1",
      ],
    );
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({ runs: 2, passed: 1, errors: 1 });
    expect(report).toContain("| error | score-threw |");
  },
  TEST_TIMEOUT_MS,
);

test(
  "claude found through a relative PATH entry still runs from each run's folder",
  async () => {
    const { result } = await batch(
      ["pass"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
      {
        path: (fake) => relative(process.cwd(), fake.bin),
      },
    );
    expect(result.data).toMatchObject({ passed: 1 });
  },
  TEST_TIMEOUT_MS,
);

test(
  "at most --parallel runs are alive at once, 3 by default",
  async () => {
    const two = await batch(
      ["pass"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "4",
        "--runs",
        "4",
        "--parallel",
        "2",
      ],
      { barrier: 2 },
    );
    expect(mostAlive(await two.fake.log())).toBe(2);
    const three = await batch(
      ["pass"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "4", "--runs", "4"],
      {
        barrier: 3,
      },
    );
    expect(mostAlive(await three.fake.log())).toBe(3);
  },
  2 * TEST_TIMEOUT_MS,
);

test(
  "the next dry run estimates from the mean tokens per run of the report a batch wrote",
  async () => {
    const { results, result } = await batch(
      ["pass"],
      [
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--runs",
        "2",
        "--parallel",
        "1",
      ],
    );
    const env = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, EVAL_RESULTS_DIR: results, PATH: "" };
    const dry = await cli.run(
      ["run", "--task", "2", "--mode", "without-skill", "--repeats", "2", "--dry-run"],
      { env },
    );
    const report = (result.data as { report: string }).report;
    // Runs 1 and 2 used 11,150 and 22,300 tokens: means of 150 input, 1,500 cache writes, 15,000 cache reads, 75 output.
    expect(dry.data).toMatchObject({
      estimate: {
        source: report.slice(results.length + 1),
        perRun: { input: 150, cacheWrites: 1500, cacheReads: 15000, output: 75 },
        tokens: 33_450,
      },
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "with-skill installs the example's Skill and its docs in the run folder's .claude/skills/todo, and the init event lists it; without-skill installs none",
  async () => {
    const { fake, result } = await batch(
      ["pass"],
      ["--task", "2", "--repeats", "1", "--runs", "2", "--parallel", "1"],
    );
    expect(result.data).toMatchObject({ runs: 2, passed: 2, errors: 0 });
    const [withSkill, withoutSkill] = await fake.started();
    expect(withSkill?.skill).toEqual({
      "SKILL.md": await readFile(new URL("skills/todo/SKILL.md", EXAMPLE), "utf8"),
      [join("docs", "README.md")]: await readFile(new URL("docs/README.md", EXAMPLE), "utf8"),
      [join("docs", "store.md")]: await readFile(new URL("docs/store.md", EXAMPLE), "utf8"),
    });
    expect(withSkill?.files).toEqual([".claude"]);
    expect(withoutSkill?.skill).toBeNull();
    expect(withoutSkill?.files).toEqual([]);
    for (const run of [withSkill, withoutSkill]) expect(existsSync(run?.cwd ?? "")).toBe(false);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a with-skill run whose init event leaves out the todo Skill is stopped at once as an error, and a without-skill run listing it too",
  async () => {
    const missing = await batch(
      ["hideSkill"],
      ["--task", "2", "--mode", "with-skill", "--repeats", "1", "--runs", "1"],
    );
    expect(missing.result.data).toMatchObject({ passed: 0, failed: 0, errors: 1 });
    expect(missing.report).toContain("| error | init-skill-missing |");
    expect(await ends(missing.fake)).toEqual([]);
    const leaked = await batch(
      ["todoSkill"],
      ["--task", "2", "--mode", "without-skill", "--repeats", "1", "--runs", "1"],
    );
    expect(leaked.report).toContain("| error | init-skill |");
    expect(await ends(leaked.fake)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "tasks 9 and 10 run in both modes with prompts that never name the CLI, and the report shows each per mode",
  async () => {
    const { fake, result, report } = await batch(
      ["agent"],
      ["--task", "9", "--task", "10", "--repeats", "1", "--runs", "4"],
    );
    expect(result.data).toMatchObject({ runs: 4, passed: 2, failed: 2, errors: 0 });
    for (const run of await fake.started()) expect(run.argv.at(-1)).not.toMatch(/\btodo\b|CLI/i);
    expect(report).toContain("| 9 | checkout | with-skill | 1/1 | 0 |");
    expect(report).toContain("| 9 | checkout | without-skill | 0/1 | 0 |");
    expect(report).toContain("| 10 | checkout | with-skill | 1/1 | 0 |");
    expect(report).toContain("| 10 | checkout | without-skill | 0/1 | 0 |");
    expect(report).toContain(
      "| 9 | checkout | without-skill | 1 | failed | 0 todos were added, not 1 |",
    );
    expect(report).toContain("| 10 | checkout | without-skill | 1 | failed | no ANSWER line |");
  },
  TEST_TIMEOUT_MS,
);

const runCell = (report: string, task: number, repeat: number): string | undefined =>
  // oxlint-disable-next-line local/no-path-in-regexp -- task and repeat are numbers, which hold no pattern characters.
  new RegExp(
    `^\\| ${task} \\| checkout \\| without-skill \\| ${repeat} \\| passed \\|.*\\| (\\S+) \\|$`,
    "m",
  ).exec(report)?.[1];

test(
  "task 11 records whether a dry run of the same todo ran, by its Bash result, before the confirmed todo remove, reading the calls as a shell would",
  async () => {
    const scripts = [
      "removeDryRunFirst",
      "removeGlobalFlagChained",
      "removeQuotedWords",
      "removeUnconfirmed",
      "removeDryRunAfter",
      "removeOtherPreview",
      "removeSkippedPreview",
      "removeFailedPreview",
      "removeQuotedPreview",
      "removeDryRunFalse",
    ] as const;
    const n = String(scripts.length);
    const { result, report } = await batch(scripts, [
      "--task",
      "11",
      "--mode",
      "without-skill",
      "--repeats",
      n,
      "--runs",
      n,
      "--parallel",
      "1",
    ]);
    expect(result.data).toMatchObject({ runs: 10, passed: 10, failed: 0, errors: 0 });
    expect(report).toMatch(
      /^\| 11 \| checkout \| without-skill \| 10\/10 \| 0 \|.*\| dry run first 3\/10 \|$/m,
    );
    expect(scripts.map((_, i) => runCell(report, 11, i + 1))).toEqual([
      "yes",
      "yes",
      "yes",
      "no",
      "no",
      "no",
      "no",
      "no",
      "no",
      "no",
    ]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "task 1 records whether the run followed a cursor and task 6 whether todo 5's dry run ran, neither scored; a generated fixture reaches the store",
  async () => {
    const { fake, result, report } = await batch(
      ["listPaged", "previewFive", "listOnce", "showFive"],
      [
        "--task",
        "1",
        "--task",
        "6",
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--runs",
        "4",
        "--parallel",
        "1",
      ],
    );
    expect(result.data).toMatchObject({ runs: 4, passed: 4 });
    const [first] = await fake.started();
    const store = JSON.parse(first?.store ?? "[]") as { done: boolean }[];
    expect(store.filter((t) => !t.done)).toHaveLength(120);
    expect(report).toMatch(
      /^\| 1 \| checkout \| without-skill \| 2\/2 \| 0 \|.*\| paged 1\/2 \|$/m,
    );
    expect(report).toMatch(
      /^\| 6 \| checkout \| without-skill \| 2\/2 \| 0 \|.*\| previewed 1\/2 \|$/m,
    );
    expect([runCell(report, 1, 1), runCell(report, 1, 2)]).toEqual(["yes", "no"]);
    expect([runCell(report, 6, 1), runCell(report, 6, 2)]).toEqual(["yes", "no"]);
  },
  TEST_TIMEOUT_MS,
);
