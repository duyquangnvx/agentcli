import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { outputFile } from "@duyquangnvx/agentcli";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { cli as todo } from "../src/cli.ts";

const todos = [
  { id: 1, title: "Buy milk", priority: "medium", tags: ["home"], done: false },
  { id: 2, title: "File taxes", priority: "high", tags: ["money"], done: true },
];

let env: Readonly<Record<string, string>> = {};

beforeEach(async () => {
  const file = join(await tempDir("todo-"), "todos.json");
  await writeFile(file, JSON.stringify(todos));
  env = { TODO_FILE: file };
});

const cli = {
  run: (argv: readonly string[], options: { readonly isTTY?: boolean } = {}) =>
    todo.run(argv, { ...options, env }),
};

test("list prints the open todos as JSON", async () => {
  const r = await cli.run(["list"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual([todos[0]]);
});

test("list --all --tag money includes done todos carrying the tag", async () => {
  expect((await cli.run(["list", "--all", "--tag", "money"])).data).toEqual([todos[1]]);
});

test("list on a TTY shows one line per todo", async () => {
  expect((await cli.run(["list", "--all"], { isTTY: true })).stdout).toBe(
    "[ ] #1 Buy milk (medium)\n[x] #2 File taxes (high)",
  );
});

test("show prints one todo by its id", async () => {
  expect((await cli.run(["show", "2"])).data).toEqual(todos[1]);
});

test("show with an unknown id fails exit 3 as NOT_FOUND with a hint", async () => {
  const r = await cli.run(["show", "99"]);
  expect(r.exitCode).toBe(3);
  expect(r.error).toEqual({
    code: "NOT_FOUND",
    message: "No todo with id 99.",
    hint: "Run `todo list --all` to see valid ids.",
    retryable: false,
  });
});

test("root help lists list and show, and show's help names NOT_FOUND", async () => {
  const root = await cli.run([]);
  expect(root.exitCode).toBe(0);
  expect(root.stdout).toMatch(/\n {2}list +List todos.*\n {2}show +Show one todo by its id\./);
  expect((await cli.run(["show", "--help"])).stdout).toMatch(
    /Errors:\n {2}NOT_FOUND {2}3 {2}No todo has that id\./,
  );
});

test("--schema publishes show's NOT_FOUND with exit code 3", async () => {
  expect((await cli.run(["show", "--schema"])).data).toMatchObject({
    errors: { NOT_FOUND: { exitCode: 3, description: "No todo has that id." } },
    examples: [{ line: "todo show 3", argv: ["show", "3"] }],
  });
});

test("TODO_FILE is a declared variable: help lists it, and the env file can set it", async () => {
  expect((await cli.run(["list", "--help"])).stdout).toMatch(
    /Environment:\n {2}TODO_FILE {12}Path to the JSON store \(default: "\.todos\.json"\)\n {2}AGENTCLI_OUTPUT_DIR {2}Folder to write Output Files into, instead of \.<bin>\/output\/ in the working folder; a relative one counts from the working folder\n/,
  );
  const envFile = join(await tempDir("todo-"), ".env");
  await writeFile(envFile, `TODO_FILE=${env.TODO_FILE}\n`);
  expect((await todo.run(["show", "1"], { env: {}, envFile })).data).toEqual(todos[0]);
});

const many = [
  { id: 1, title: "A", priority: "medium", tags: [], done: false },
  { id: 2, title: "B", priority: "medium", tags: ["work"], done: false },
  { id: 3, title: "C", priority: "medium", tags: ["work"], done: true },
  { id: 4, title: "D", priority: "medium", tags: ["work"], done: false },
];
const argvOf = (command: string | undefined) => command?.split(" ").slice(1) ?? [];

test("running list's next.command returns the following page; the last page has no next", async () => {
  await writeFile(env.TODO_FILE ?? "", JSON.stringify(many));
  const first = await cli.run(["list", "--limit", "2"]);
  expect(first.data).toEqual([many[0], many[1]]);
  expect(first.next).toEqual({ command: "todo list --limit 2 --cursor 2", cursor: "2" });
  const rest = await cli.run(argvOf(first.next?.command));
  expect(rest.data).toEqual([many[3]]);
  expect(rest.next).toBeUndefined();
  expect(rest.stderr).toBe("");
});

test("list's next keeps the call's other flags", async () => {
  await writeFile(env.TODO_FILE ?? "", JSON.stringify(many));
  const first = await cli.run(["list", "--all", "--tag", "work", "--limit", "1"]);
  expect(first.next?.command).toBe("todo list --all --tag work --limit 1 --cursor 1");
  expect((await cli.run(argvOf(first.next?.command))).data).toEqual([many[2]]);
});

test("list with a cursor it never returned fails as a usage error", async () => {
  const r = await cli.run(["list", "--cursor", "x"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("INVALID_CURSOR");
});

test("list --max hints --tag or --limit", async () => {
  expect((await cli.run(["list", "--max", "5"])).error?.hint).toBe(
    "Did you mean --tag or --limit?",
  );
});

test("add creates a todo with the next id, and done marks one completed", async () => {
  const added = await cli.run(["add", "Water plants", "--priority", "high", "--tags", "home"]);
  expect(added.data).toEqual({
    id: 3,
    title: "Water plants",
    priority: "high",
    tags: ["home"],
    done: false,
  });
  expect((await cli.run(["done", "1"])).data).toEqual({ ...todos[0], done: true });
  expect((await cli.run(["list"])).data).toEqual([added.data]);
});

test("add and done each write one log line on stderr, outside the result", async () => {
  const added = await cli.run(["add", "Water plants"]);
  expect(added.stderr).toBe("Saved todo 3 to the store.");
  const done = await cli.run(["done", "1"]);
  expect(done.stderr).toBe("Marked todo 1 done in the store.");
  expect(done.data).toEqual({ ...todos[0], done: true });
});

test("add --dry-run shows the todo it would create and the call that creates it, and saves nothing", async () => {
  const r = await cli.run(["add", "Water plants", "--tags", "home,garden", "--dry-run"]);
  expect(r.data).toEqual({
    create: {
      id: 3,
      title: "Water plants",
      priority: "medium",
      tags: ["home", "garden"],
      done: false,
    },
  });
  expect(r.dryRun).toEqual({ command: "todo add 'Water plants' --tags home --tags garden" });
  expect((await cli.run(["list", "--all"])).data).toEqual(todos);
});

test("done --dry-run on an unknown id fails as the real call would", async () => {
  const r = await cli.run(["done", "9", "--dry-run"]);
  expect(r.exitCode).toBe(3);
  expect(r.error?.code).toBe("NOT_FOUND");
});

test("remove runs only with --confirm naming its id, and its dry run hands back that call", async () => {
  expect((await cli.run(["remove", "1"])).error?.code).toBe("CONFIRMATION_REQUIRED");
  expect((await cli.run(["remove", "1", "--confirm", "2"])).error?.code).toBe(
    "CONFIRMATION_MISMATCH",
  );
  const preview = await cli.run(["remove", "1", "--dry-run"]);
  expect(preview.data).toEqual({ remove: todos[0] });
  expect(preview.dryRun).toEqual({ command: "todo remove 1 --confirm 1" });
  expect((await cli.run(["remove", "1", "--confirm", "1"])).data).toEqual(todos[0]);
  expect((await cli.run(["list", "--all"])).data).toEqual([todos[1]]);
});

test("remove's help shows its example as a dry run and asks for --confirm <id>", async () => {
  const help = (await cli.run(["remove", "--help"])).stdout;
  expect(help).toMatch(/Destructive: requires --confirm <id>\./);
  expect(help).toMatch(/Examples:\n {2}todo remove 3 --dry-run/);
  expect((await cli.run([])).stdout).toMatch(
    /\n {2}remove +Remove a todo by its id\. \(destructive\)/,
  );
});

const DOCS = fileURLToPath(new URL("../docs", import.meta.url));

test("root --help ends with the docs folder, its README and the store guide", async () => {
  const { stdout } = await cli.run(["--help"]);

  expect(stdout.endsWith(`\n\nDocs: ${DOCS}\n  README.md  todo\n  store.md   The todo store`)).toBe(
    true,
  );
});

test("root --schema names the docs folder and the store guide", async () => {
  expect((await cli.run(["--schema"])).data).toMatchObject({
    version: "0.1.0",
    docs: {
      path: DOCS,
      files: [
        { path: "README.md", title: "todo" },
        { path: "store.md", title: "The todo store" },
      ],
    },
  });
});

const Reported = z.object({ report: outputFile, todos: z.number() });

test("report writes the todos as a Markdown checklist into .todo/output/ and prints its path", async () => {
  const cwd = await tempDir("todo-report-");
  const r = await todo.run(["report"], { env, cwd });
  expect(r.exitCode).toBe(0);
  const { report, todos: count } = Reported.parse(r.data);
  expect(count).toBe(2);
  expect(dirname(report.path)).toBe(join(cwd, ".todo", "output"));
  expect(report.type).toBe("text/markdown");
  expect(await readFile(report.path, "utf8")).toBe(
    "# Todos\n\n- [ ] #1 Buy milk (medium)\n- [x] #2 File taxes (high)\n",
  );
});

const Exported = z.object({ count: z.number(), file: outputFile });

test("list --export writes every todo as one JSONL line into .todo/output/", async () => {
  const cwd = await tempDir("todo-export-");
  const r = await todo.run(["list", "--all", "--export", "--fields", "id,title"], { env, cwd });
  expect(r.exitCode).toBe(0);
  const { count, file } = Exported.parse(r.data);
  expect(count).toBe(2);
  expect(dirname(file.path)).toBe(join(cwd, ".todo", "output"));
  expect(file.type).toBe("application/jsonl");
  expect(await readFile(file.path, "utf8")).toBe(
    '{"id":1,"title":"Buy milk"}\n{"id":2,"title":"File taxes"}\n',
  );
});

test("help lists each command by its Summary, and help output and help errors print the Help Topics", async () => {
  const root = (await cli.run(["--help"])).stdout;
  expect(root).toContain("Commands:\n  add     Create a todo and return it with its new id.\n");
  expect(root).toContain('Run "todo help output" for the full contract');
  expect((await cli.run(["help", "output"])).stdout).toMatch(/^Output: piped or with --json/);
  expect((await cli.run(["help", "errors"])).stdout).toMatch(/^Exit codes:\n {2}0 {2}ok\n/);
});

test("on a TTY help wraps at the terminal's width, but for a word too long to break; piped, each row stays whole", async () => {
  const narrow = { isTTY: true, columns: 70, env: { ...env, NO_COLOR: "1" } };
  for (const argv of [["--help"], ["add", "--help"], ["help", "output"], ["help", "errors"]]) {
    const lines = (await todo.run(argv, narrow)).stdout.split("\n");
    expect(lines.filter((line) => line.length > 70 && line.trim().includes(" "))).toEqual([]);
  }
  expect(
    (await todo.run(["help", "output"], { env, columns: 70 })).stdout.split("\n"),
  ).toHaveLength(1);
});
