import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { cli } from "../example/cli.ts";
import { createCli, defineCommand } from "../src/index.ts";

let env: Record<string, string>;
beforeEach(async () => {
  env = {
    TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json"),
  };
  for (const title of ["A", "B", "C"]) await cli.run(["add", title], { env });
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });

test("a truncated result prints its data and ends stderr with how to fetch the rest", async () => {
  const r = await run(["list", "--limit", "2"]);
  expect(JSON.parse(r.stdout).todos).toMatchObject([{ id: 1 }, { id: 2 }]);
  expect(JSON.parse(r.stderr.split("\n").at(-1) ?? "")).toEqual({
    next: {
      input: { all: false, limit: 2, offset: 2 },
      command: "todo list --limit 2 --offset 2",
    },
  });
  expect(r.next?.command).toBe("todo list --limit 2 --offset 2");
  const rest = await run(["list", "--input", JSON.stringify(r.next?.input ?? {})]);
  expect(rest.data.todos).toMatchObject([{ id: 3 }]);
  expect(rest.next).toBeUndefined();
  expect(rest.stderr).toBe("");
});

test("the next line comes after every log line", async () => {
  const paged = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Page.",
        input: z.object({ page: z.number().int().default(1).describe("Page") }),
        examples: [{ input: { page: 1 } }],
        run: ({ page }, ctx) => {
          ctx.log("fetching");
          return ctx.truncated([page], { page: page + 1 });
        },
      }),
    },
  });
  const r = await paged.run(["go"]);
  expect(r.stdout).toBe("[1]");
  expect(r.stderr).toBe('fetching\n{"next":{"input":{"page":2},"command":"x go --page 2"}}');
});

test("--fields projects stdout and keeps next", async () => {
  const r = await run(["list", "--limit", "1", "--fields", "total"]);
  expect(r.stdout).toBe('{"total":3}');
  expect(r.next?.command).toBe("todo list --limit 1 --offset 1");
});

test("on a TTY the next command goes to stderr", async () => {
  const r = await run(["list", "--limit", "2"], { isTTY: true });
  expect(r.stdout).not.toMatch(/more:/);
  expect(r.stderr).toBe("more: todo list --limit 2 --offset 2");
});

test("a next input that fails the input schema is a bug in the CLI", async () => {
  const bad = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Page.",
        input: z.object({ page: z.number().int().positive().describe("Page") }),
        examples: [{ input: { page: 1 } }],
        run: (_, ctx) => ctx.truncated([1], { page: -1 }),
      }),
    },
  });
  const r = await bad.run(["go", "--page", "1"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
});
