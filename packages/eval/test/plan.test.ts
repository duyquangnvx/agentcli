import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, expect, test } from "vitest";

import { cli } from "../src/cli.ts";
import { shellWord } from "../src/preflight.ts";

const EVAL_RUNS_WITH_FILE_MODES = process.platform !== "win32" && process.getuid?.() !== 0;
// oxlint-disable-next-line vitest/no-disabled-tests, vitest/valid-title -- the eval is POSIX-only, as packages/eval/README.md states, and file modes do not bind root; valid-title reads runIf's condition as a title.
const testWhereEvalRuns = test.runIf(EVAL_RUNS_WITH_FILE_MODES);

const TOKEN = "sk-ant-oat-secret-token";

let env: Readonly<Record<string, string>> = {};

beforeEach(async () => {
  const results = await mkdtemp(join(tmpdir(), "eval-results-"));
  env = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, EVAL_RESULTS_DIR: results, PATH: "" };
});

test("--dry-run prints tasks × refs × modes × repeats, the run count and an estimate, and runs nothing", async () => {
  const r = await cli.run(["run", "--task", "2", "--repeats", "4", "--dry-run"], { env });
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({
    tasks: [2],
    refs: [{ name: "checkout", commit: null, skill: true }],
    modes: ["with-skill", "without-skill"],
    repeats: 4,
    runs: 8,
    model: "claude-opus-5-5",
    estimate: { source: "guess" },
  });
});

test("--mode runs one mode alone, and the dry run's command names it", async () => {
  const r = await cli.run(
    ["run", "--task", "9", "--task", "10", "--mode", "with-skill", "--repeats", "3", "--dry-run"],
    { env },
  );
  expect(r.data).toMatchObject({
    tasks: [9, 10],
    modes: ["with-skill"],
    runs: 6,
    command:
      "pnpm eval run --task 9 --task 10 --mode with-skill --model claude-opus-5-5 --parallel 3 --repeats 3 --runs 6",
  });
});

test("an unknown --mode, or an empty mode list in JSON input, fails as a usage error", async () => {
  const r = await cli.run(["run", "--mode", "skill", "--dry-run"], { env });
  expect(r.exitCode).toBe(2);
  const empty = await cli.run(["run", "--input", "-", "--dry-run"], {
    env,
    stdin: JSON.stringify({ mode: [] }),
  });
  expect(empty.exitCode).toBe(2);
});

test("the help example's --runs matches the plan it names", async () => {
  const r = await cli.run(["run", "--task", "2", "--mode", "without-skill", "--dry-run"], { env });
  const help = await cli.run(["run", "--help"], { env });
  expect(help.stdout).toContain("--task 2 --mode without-skill --runs 5");
  expect(r.data).toMatchObject({ runs: 5 });
});

test("without a report, the estimate is RUN_TOKENS_GUESS per run, priced at the model's API rates", async () => {
  const r = await cli.run(
    ["run", "--task", "2", "--mode", "without-skill", "--repeats", "4", "--dry-run"],
    { env },
  );
  // 1,000 input, 30,000 cache writes, 200,000 cache reads and 3,000 output tokens a run, at $4, $5, $0.20 and $20 per million.
  expect(r.data).toMatchObject({ estimate: { tokens: 936_000 } });
  expect((r.data as { estimate: { usd: number } }).estimate.usd).toBeCloseTo(1.016);
});

test("a model without a price gets a token estimate and no price", async () => {
  const r = await cli.run(["run", "--model", "claude-unknown-1", "--dry-run"], { env });
  expect(r.data).toMatchObject({ model: "claude-unknown-1", estimate: { usd: null } });
});

test("run with --runs different from the plan fails RUNS_MISMATCH, exit 2, naming the planned count", async () => {
  const r = await cli.run(["run", "--task", "2", "--repeats", "3", "--runs", "5"], { env });
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("RUNS_MISMATCH");
  expect(r.error?.hint).toMatch(/--runs 6\b/);
  expect(r.error?.hint).toMatch(/--dry-run/);
  expect(r.error?.details).toEqual({ plannedRuns: 6 });
});

test("the dry run gives the exact command that starts the batch, with --runs", async () => {
  const r = await cli.run(
    [
      "run",
      "--task",
      "2",
      "--repeats",
      "4",
      "--parallel",
      "2",
      "--model",
      "claude-sonnet-5-5",
      "--dry-run",
    ],
    { env },
  );
  expect(r.data).toMatchObject({
    command:
      "pnpm eval run --task 2 --mode with-skill --mode without-skill --model claude-sonnet-5-5 --parallel 2 --repeats 4 --runs 8",
  });
  expect(r.dryRun?.command).toMatch(/^agentcli-eval run /);
});

test("run without --runs fails as a usage error naming the planned count", async () => {
  const r = await cli.run(["run", "--task", "2"], { env });
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("RUNS_MISMATCH");
  expect(r.error?.hint).toMatch(/--runs 10\b/);
});

test("run without CLAUDE_CODE_OAUTH_TOKEN fails MISSING_ENV before any run", async () => {
  const { CLAUDE_CODE_OAUTH_TOKEN: _, ...rest } = env;
  const r = await cli.run(["run", "--task", "2", "--runs", "10"], { env: rest });
  expect(r.error?.code).toBe("MISSING_ENV");
  expect(r.exitCode).toBe(2);
});

test("an unknown --task fails UNKNOWN_TASK, exit 2, listing the tasks", async () => {
  const r = await cli.run(["run", "--task", "99", "--dry-run"], { env });
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNKNOWN_TASK");
  expect(r.error?.hint).toMatch(/\b2\b/);
});

const TODO_SUITE_ID = "packages/eval/src/todo-suite.ts";

const reportStarted = (started: string, input: number, scored = 1, suite = TODO_SUITE_ID) =>
  `# Eval report\n\n- Suite: ${suite}\n- Model: claude-opus-5-5\n- Started: ${started}\n- Scored runs: ${scored}\n- Mean tokens per run: input ${input}, cache writes 0, cache reads 0, output 0\n`;

test("the estimate uses the mean tokens per run of the report that started last with a scored run", async () => {
  const results = env.EVAL_RESULTS_DIR ?? "";
  await writeFile(
    join(results, "2026-11-21-checkout.md"),
    reportStarted("2026-11-21T08:00:00.000Z", 700),
  );
  await writeFile(
    join(results, "2026-11-21-checkout-2.md"),
    reportStarted("2026-11-21T09:00:00.000Z", 900),
  );
  await writeFile(
    join(results, "2026-11-19-checkout.md"),
    reportStarted("2026-11-19T09:00:00.000Z", 500),
  );
  await writeFile(join(results, "notes.md"), "# Not a report\n");
  await writeFile(
    join(results, "2026-11-22-checkout.md"),
    reportStarted("2026-11-22T09:00:00.000Z", 1, 0),
  );
  const r = await cli.run(["run", "--task", "2", "--repeats", "2", "--dry-run"], { env });
  expect(r.data).toMatchObject({
    estimate: {
      source: "2026-11-21-checkout-2.md",
      perRun: { input: 900, cacheWrites: 0, cacheReads: 0, output: 0 },
      tokens: 3_600,
    },
  });
});

test("a results folder that cannot be read fails RESULTS_DIR_UNUSABLE naming it, even on a dry run", async () => {
  const file = join(env.EVAL_RESULTS_DIR ?? "", "not-a-folder");
  await writeFile(file, "");
  const r = await cli.run(["run", "--task", "2", "--dry-run"], {
    env: { ...env, EVAL_RESULTS_DIR: file },
  });
  expect(r.error?.code).toBe("RESULTS_DIR_UNUSABLE");
  expect(r.error?.message).toContain(file);
});

testWhereEvalRuns(
  "a results folder that cannot be written fails RESULTS_DIR_UNUSABLE before any run",
  async () => {
    const results = env.EVAL_RESULTS_DIR ?? "";
    await chmod(results, 0o555);
    const r = await cli.run(["run", "--task", "2", "--runs", "10"], { env });
    await chmod(results, 0o755);
    expect(r.error?.code).toBe("RESULTS_DIR_UNUSABLE");
    expect(r.error?.message).toContain(results);
  },
);

test("a run folder under a CLAUDE.md, CLAUDE.local.md or .claude/ fails RUN_FOLDER_UNSAFE before any run", async () => {
  for (const marker of ["CLAUDE.md", "CLAUDE.local.md", ".claude"]) {
    const checkout = await mkdtemp(join(tmpdir(), "eval-checkout-"));
    if (marker === ".claude") await mkdir(join(checkout, marker));
    else await writeFile(join(checkout, marker), "");
    const base = join(checkout, "tmp", "deeper");
    await mkdir(base, { recursive: true });
    const r = await cli.run(["run", "--task", "2", "--runs", "10"], {
      env: { ...env, TMPDIR: base },
    });
    expect(r.error?.code).toBe("RUN_FOLDER_UNSAFE");
    expect(r.error?.message).toContain(marker);
  }
});

test("probe --dry-run plans one run and names the command that starts it, spawning nothing", async () => {
  const r = await cli.run(["probe", "--dry-run"], { env });
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({
    runs: 1,
    model: "claude-opus-5-5",
    command: "pnpm eval probe --model claude-opus-5-5 --runs 1",
  });
});

test("probe without --runs 1 fails RUNS_MISMATCH naming the planned count, before anything runs", async () => {
  for (const argv of [["probe"], ["probe", "--runs", "2"]]) {
    const r = await cli.run(argv, { env });
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({ code: "RUNS_MISMATCH", details: { plannedRuns: 1 } });
    expect(r.error?.hint).toContain("--runs 1");
  }
});

test("probe without CLAUDE_CODE_OAUTH_TOKEN fails MISSING_ENV", async () => {
  const { CLAUDE_CODE_OAUTH_TOKEN: _, ...rest } = env;
  const r = await cli.run(["probe", "--dry-run"], { env: rest });
  expect(r.error).toMatchObject({ code: "MISSING_ENV" });
});

const NOTES_SUITE = fileURLToPath(new URL("./fixtures/notes/eval.ts", import.meta.url));

test("--suite plans another CLI's own tasks, all of them by default, and the dry run's command names it", async () => {
  const r = await cli.run(
    ["run", "--suite", NOTES_SUITE, "--mode", "without-skill", "--repeats", "5", "--dry-run"],
    { env },
  );
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({
    suite: NOTES_SUITE,
    cli: "notes",
    tasks: [1, 2],
    refs: [{ name: "checkout", commit: null, skill: false }],
    runs: 10,
    command: `pnpm eval run --suite ${shellWord(NOTES_SUITE)} --task 1 --task 2 --mode without-skill --model claude-opus-5-5 --parallel 3 --repeats 5 --runs 10`,
  });
});

test("a --suite that is no suite fails SUITE_INVALID, exit 2, naming the problem", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eval-suite-"));
  const missing = join(dir, "missing.ts");
  const empty = join(dir, "empty.ts");
  await writeFile(empty, "export const tasks = [];\n");
  for (const path of [missing, empty]) {
    const r = await cli.run(["run", "--suite", path, "--dry-run"], { env });
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "SUITE_INVALID",
      details: { problem: expect.any(String) },
    });
  }
});

test("--task naming no task of the suite fails UNKNOWN_TASK, listing the suite's tasks", async () => {
  const r = await cli.run(["run", "--suite", NOTES_SUITE, "--task", "3", "--dry-run"], { env });
  expect(r.error).toMatchObject({ code: "UNKNOWN_TASK", hint: "Tasks: 1, 2." });
});

test("--ref with a suite whose CLI lies outside this repo fails REF_UNSUPPORTED", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eval-suite-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ bin: { far: "./far.ts" } }));
  await writeFile(join(dir, "far.ts"), "");
  const suite = join(dir, "eval.ts");
  await writeFile(
    suite,
    `export default { packageDir: ${JSON.stringify(dir)}, tasks: [{ id: 1, prompt: "Use far.", setup: async () => ({}), score: async () => ({ passed: true }) }] };\n`,
  );
  const r = await cli.run(["run", "--suite", suite, "--ref", "HEAD", "--dry-run"], { env });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({ code: "REF_UNSUPPORTED" });
});

interface PackageShape {
  readonly bin?: Readonly<Record<string, string>>;
  readonly skills?: readonly string[];
  readonly files?: Readonly<Record<string, string>>;
  readonly folders?: readonly string[];
}

/** A suite module in a scratch folder whose CLI package has the given `package.json` and files. */
async function scratchSuite(shape: PackageShape): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "eval-suite-"));
  const dir = join(root, "cli");
  await mkdir(dir);
  for (const folder of shape.folders ?? []) await mkdir(join(dir, folder), { recursive: true });
  for (const [path, text] of Object.entries(shape.files ?? { "cli.ts": "" })) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      bin: shape.bin ?? { far: "./cli.ts" },
      ...(shape.skills === undefined ? {} : { agentcli: { skills: shape.skills } }),
    }),
  );
  const suite = join(root, "eval.ts");
  await writeFile(
    suite,
    `export default { packageDir: ${JSON.stringify(dir)}, tasks: [{ id: 1, prompt: "Use far.", setup: async () => ({}), score: async () => ({ passed: true }) }] };\n`,
  );
  return suite;
}

const planOf = (suite: string, ...argv: string[]) =>
  cli.run(["run", "--suite", suite, ...argv, "--dry-run"], { env });

test.each([
  ["a command name that is no safe file name", { bin: { "../far": "./cli.ts" } }, "command"],
  ["a bin entry that does not exist", { bin: { far: "./missing.ts" } }, "missing.ts"],
  ["a bin entry that is a folder", { bin: { far: "./lib" }, folders: ["lib"] }, "lib"],
  ["a bin entry outside the package", { bin: { far: "../eval.ts" } }, "../eval.ts"],
  [
    "two Skills with the same folder name",
    {
      skills: ["a/far", "b/far"],
      files: { "cli.ts": "", "a/far/SKILL.md": "", "b/far/SKILL.md": "" },
    },
    "far",
  ],
  [
    "two Skills whose folder names match ignoring case",
    {
      skills: ["skills/Foo", "skills/foo"],
      files: { "cli.ts": "", "skills/Foo/SKILL.md": "", "skills/foo/SKILL.md": "" },
    },
    'share the name "foo"',
  ],
  [
    "a declared Skill without a SKILL.md",
    { skills: ["skills/far"], folders: ["skills/far"] },
    "SKILL.md",
  ],
] as const)(
  "a suite whose CLI declares %s fails SUITE_INVALID, exit 2, before any plan",
  async (_, shape, named) => {
    const r = await planOf(await scratchSuite(shape));
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({ code: "SUITE_INVALID" });
    expect(String((r.error?.details as { problem?: unknown } | undefined)?.problem)).toContain(
      named,
    );
  },
);

test("a bin entry that links outside the package fails SUITE_INVALID", async () => {
  const suite = await scratchSuite({ bin: { far: "./cli.ts" }, files: {} });
  const outside = join(suite, "..", "outside.ts");
  await writeFile(outside, "");
  await symlink(outside, join(suite, "..", "cli", "cli.ts"));
  const r = await planOf(suite);
  expect(r.error).toMatchObject({ code: "SUITE_INVALID" });
});

test("a declared Skill whose SKILL.md is a link, even inside the package, fails SUITE_INVALID as npm does not pack it", async () => {
  const suite = await scratchSuite({
    skills: ["skills/far"],
    files: { "cli.ts": "", "real.md": "" },
    folders: ["skills/far"],
  });
  await symlink("../../real.md", join(suite, "..", "cli", "skills/far/SKILL.md"));
  const r = await planOf(suite);
  expect(r.error).toMatchObject({ code: "SUITE_INVALID" });
  expect(String((r.error?.details as { problem?: unknown } | undefined)?.problem)).toContain(
    "SKILL.md that is a symlink",
  );
});

test("a suite whose CLI declares no Skill plans the without-skill mode alone by default, and --mode with-skill fails NO_SKILL before any plan", async () => {
  const suite = await scratchSuite({});
  const both = await planOf(suite);
  expect(both.data).toMatchObject({ refs: [{ skill: false }], modes: ["without-skill"], runs: 5 });
  const withSkill = await planOf(suite, "--mode", "with-skill");
  expect(withSkill.exitCode).toBe(2);
  expect(withSkill.error).toMatchObject({ code: "NO_SKILL" });
});

test("a suite whose CLI declares a Skill with a SKILL.md plans both modes", async () => {
  const suite = await scratchSuite({
    skills: ["skills/far"],
    files: { "cli.ts": "", "skills/far/SKILL.md": "" },
  });
  const r = await planOf(suite);
  expect(r.data).toMatchObject({ refs: [{ skill: true }], runs: 10 });
});

test("the estimate takes its baseline only from reports of the same suite, a report without a Suite line being the todo example's", async () => {
  const results = env.EVAL_RESULTS_DIR ?? "";
  await writeFile(join(results, "a.md"), reportStarted("2026-11-21T08:00:00.000Z", 700));
  await writeFile(
    join(results, "b.md"),
    reportStarted("2026-11-21T09:00:00.000Z", 300, 1, "packages/eval/test/fixtures/notes/eval.ts"),
  );
  await writeFile(
    join(results, "c.md"),
    reportStarted("2026-11-21T10:00:00.000Z", 900).replace(`- Suite: ${TODO_SUITE_ID}\n`, ""),
  );
  const todo = await cli.run(["run", "--task", "2", "--dry-run"], { env });
  expect(todo.data).toMatchObject({ estimate: { source: "c.md" } });
  const notes = await planOf(NOTES_SUITE, "--mode", "without-skill");
  expect(notes.data).toMatchObject({ estimate: { source: "b.md" } });
});
