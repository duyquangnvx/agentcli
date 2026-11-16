import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { cli } from "../example/cli.ts";

let env: Record<string, string>;
beforeEach(async () => {
  env = {
    TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json"),
  };
  for (const title of ["A", "B", "C"]) await cli.run(["add", title], { env });
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });
const argvOf = (command: string | undefined) => command?.split(" ").slice(1) ?? [];

test("running next.command returns the following page, and the last page has no next", async () => {
  const first = await run(["list", "--limit", "2"]);
  expect(first.data).toMatchObject([{ id: 1 }, { id: 2 }]);
  expect(first.next?.command).toMatch(/^todo list .*--cursor /);
  const rest = await run(argvOf(first.next?.command));
  expect(rest.data).toMatchObject([{ id: 3 }]);
  expect(rest.next).toBeUndefined();
  expect(rest.stderr).toBe("");
});

test("next.command keeps the call's other flags, including an explicit --limit", async () => {
  await run(["add", "D", "--tags", "work"]);
  await run(["add", "E", "--tags", "work"]);
  await run(["done", "4"]);
  const first = await run(["list", "--all", "--tag", "work", "--limit", "1"]);
  expect(first.data).toMatchObject([{ id: 4 }]);
  expect(first.next).toEqual({
    cursor: "1",
    command: "todo list --all --tag work --limit 1 --cursor 1",
  });
  expect((await run(argvOf(first.next?.command))).data).toMatchObject([{ id: 5 }]);
});

test("on a TTY the next command goes to stderr", async () => {
  const r = await run(["list", "--limit", "2"], { isTTY: true });
  expect(r.stdout).not.toMatch(/more:/);
  expect(r.stderr).toBe("more: todo list --limit 2 --cursor 2");
});

test("--fields projects each item of a page and keeps next", async () => {
  const r = await run(["list", "--limit", "2", "--fields", "id"]);
  expect(r.stdout).toBe('[{"id":1},{"id":2}]');
  expect(r.next?.command).toBe("todo list --limit 2 --cursor 2 --fields id");
});
