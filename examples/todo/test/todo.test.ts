import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { cli as todo } from "../cli.ts";

const todos = [
  { id: 1, title: "Buy milk", priority: "medium", tags: ["home"], done: false },
  { id: 2, title: "File taxes", priority: "high", tags: ["money"], done: true },
];

let env: Readonly<Record<string, string>> = {};

beforeEach(async () => {
  const file = join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json");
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
  expect(root.stdout).toMatch(/\n {2}list {2}List todos.*\n {2}show {2}Show one todo by its id\./);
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
    /Environment:\n {2}TODO_FILE {2}Path to the JSON store \(default: "\.todos\.json"\)/,
  );
  const envFile = join(await mkdtemp(join(tmpdir(), "todo-")), ".env");
  await writeFile(envFile, `TODO_FILE=${env.TODO_FILE}\n`);
  expect((await todo.run(["show", "1"], { env: {}, envFile })).data).toEqual(todos[0]);
});
