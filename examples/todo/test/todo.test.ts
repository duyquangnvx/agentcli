import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { cli } from "../cli.ts";

const todos = [
  { id: 1, title: "Buy milk", priority: "medium", tags: ["home"], done: false },
  { id: 2, title: "File taxes", priority: "high", tags: ["money"], done: true },
];

beforeEach(async () => {
  const file = join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json");
  await writeFile(file, JSON.stringify(todos));
  vi.stubEnv("TODO_FILE", file);
  return () => vi.unstubAllEnvs();
});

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
