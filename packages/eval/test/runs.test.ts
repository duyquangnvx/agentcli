import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { cli } from "../src/cli.ts";
import {
  type Behaviour,
  FAKE_VERSION,
  type FakeClaude,
  fakeClaude,
  type Logged,
} from "./fake-claude.ts";

const TOKEN = "sk-ant-oat-secret-token";
const TEST_TIMEOUT_MS = 180_000;
const POLL_MS = 20;
const FIXTURE = new URL("../fixtures/task-2.json", import.meta.url);
const PROMPT = 'Mark "File taxes" done. Use the `todo` CLI.';

interface Batch {
  readonly fake: FakeClaude;
  readonly result: Awaited<ReturnType<typeof cli.run>>;
  readonly report: string;
  readonly results: string;
}

async function batch(
  behaviours: readonly Behaviour[],
  argv: readonly string[],
  options: {
    readonly holdMs?: number;
    readonly holdUntilStarted?: number;
    readonly clock?: (fake: FakeClaude) => Clock;
  } = {},
): Promise<Batch> {
  const fake = await fakeClaude({
    behaviours,
    holdMs: options.holdMs,
    holdUntilStarted: options.holdUntilStarted,
  });
  const results = await mkdtemp(join(tmpdir(), "eval-results-"));
  const env = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, EVAL_RESULTS_DIR: results, PATH: fake.bin };
  const clock = options.clock?.(fake);
  const result = await cli.run(["run", ...argv], { env, ...(clock ? { clock } : {}) });
  const path = (result.data as { report?: string } | undefined)?.report;
  const report = path ? await readFile(path, "utf8") : "";
  return { fake, result, report, results };
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
};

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
      ["--task", "2", "--runs", "5", "--parallel", "1"],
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
      /\| Repeat \| Tasks passed \|\n.*\n\| 1 \| 1 \|\n\| 2 \| 1 \|\n\| 3 \| 0 \|\n\| 4 \| 1 \|\n\| 5 \| 1 \|/,
    );
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run's tokens are its result's usage, never the assistant messages' usage added on top",
  async () => {
    const { report } = await batch(["pass"], ["--task", "2", "--repeats", "1", "--runs", "1"]);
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
      ["--task", "2", "--repeats", "1", "--runs", "1"],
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
      ["--task", "2", "--repeats", "2", "--runs", "2", "--model", "claude-sonnet-5-5"],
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
        "Bash,Read",
        "--allowedTools",
        "Bash,Read",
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
    const { fake } = await batch(["pass"], ["--task", "2", "--repeats", "1", "--runs", "1"]);
    const [run] = await fake.started();
    expect(run?.argv.slice(4, 6)).toEqual(["--model", "claude-opus-5-5"]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "each run has its own temporary folder as cwd and HOME and its own copy of the fixture, removed afterwards",
  async () => {
    const { fake } = await batch(["pass"], ["--task", "2", "--repeats", "3", "--runs", "3"], {
      holdMs: 200,
    });
    const started = await fake.started();
    const fixture = await readFile(FIXTURE, "utf8");
    expect(new Set(started.map((r) => r.cwd)).size).toBe(3);
    expect(new Set(started.map((r) => r.env.TODO_FILE)).size).toBe(3);
    for (const run of started) {
      expect(run.cwd).toContain("agentcli-eval-");
      expect(run.env.HOME).toBe(run.cwd);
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
      ["--task", "2", "--repeats", "2", "--runs", "2"],
    );
    for (const run of await fake.started()) {
      expect(run.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
      // macOS adds __CF_USER_TEXT_ENCODING to every process's environment.
      const keys = Object.keys(run.env).filter((key) => !key.startsWith("__CF_"));
      expect(keys.toSorted()).toEqual(["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "PATH", "TODO_FILE"]);
    }
    expect(result.stdout).not.toContain(TOKEN);
    expect(result.stderr).not.toContain(TOKEN);
    expect(report).not.toContain(TOKEN);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run whose init event lists a tool beyond Bash and Read, or an MCP server, is an error",
  async () => {
    const { result, report } = await batch(
      ["extraTool", "mcp"],
      ["--task", "2", "--repeats", "2", "--runs", "2", "--parallel", "1"],
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 0, errors: 2 });
    expect(report).toContain("| error | the init event lists tools beyond Bash and Read: Write |");
    expect(report).toContain("| error | the init event lists MCP servers: github |");
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run stopped by a rate limit is an error, counted in the report and left out of the pass rate",
  async () => {
    const { result, report } = await batch(
      ["pass", "rateLimit", "pass"],
      ["--task", "2", "--repeats", "3", "--runs", "3", "--parallel", "1"],
    );
    expect(result.data).toMatchObject({ passed: 2, failed: 0, errors: 1 });
    expect(report).toContain("| 2 | checkout | without-skill | 2/2 | 1 |");
    expect(report).toContain("| error | rate limit |");
  },
  TEST_TIMEOUT_MS,
);

test(
  "a run past RUN_TIMEOUT_MS has its process group killed and fails with reason timeout",
  async () => {
    const hanging = async (fake: FakeClaude, signal: AbortSignal) => {
      while (!signal.aborted && !(await fake.log()).some((e) => e.event === "hanging")) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    };
    const { fake, result, report } = await batch(
      ["hang"],
      ["--task", "2", "--repeats", "1", "--runs", "1"],
      {
        clock: (fake) => ({ now: () => Date.now(), sleep: (_ms, signal) => hanging(fake, signal) }),
      },
    );
    expect(result.data).toMatchObject({ passed: 0, failed: 1, errors: 0 });
    expect(report).toContain("| failed | timeout |");
    const child = (await fake.log()).find((e) => e.event === "hanging");
    expect(child?.event === "hanging" && isRunning(child.child)).toBe(false);
  },
  TEST_TIMEOUT_MS,
);

test(
  "at most --parallel runs are alive at once, 3 by default",
  async () => {
    const two = await batch(
      ["pass"],
      ["--task", "2", "--repeats", "4", "--runs", "4", "--parallel", "2"],
      {
        holdMs: 2_000,
        holdUntilStarted: 2,
      },
    );
    expect(mostAlive(await two.fake.log())).toBe(2);
    const three = await batch(["pass"], ["--task", "2", "--repeats", "4", "--runs", "4"], {
      holdMs: 2_000,
      holdUntilStarted: 3,
    });
    expect(mostAlive(await three.fake.log())).toBe(3);
  },
  2 * TEST_TIMEOUT_MS,
);

test(
  "the next dry run estimates from the mean tokens per run of the report a batch wrote",
  async () => {
    const { results, result } = await batch(
      ["pass"],
      ["--task", "2", "--repeats", "2", "--runs", "2", "--parallel", "1"],
    );
    const env = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, EVAL_RESULTS_DIR: results, PATH: "" };
    const dry = await cli.run(["run", "--task", "2", "--repeats", "2", "--dry-run"], { env });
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
