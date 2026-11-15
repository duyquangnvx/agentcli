import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { cli } from "../example/cli.js";
import { createCli, defineCommand } from "../src/index.js";

let env: Record<string, string>;
beforeEach(async () => {
  env = {
    TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json"),
  };
  for (const title of ["A", "B", "C"]) await cli.run(["add", title], { env });
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });

test("a truncated result says how to fetch the rest, as input and as a command line", async () => {
  const r = await run(["list", "--limit", "2"]);
  expect(r.envelope?.data.todos.map((t: any) => t.id)).toEqual([1, 2]);
  expect(r.envelope).toMatchObject({
    next: {
      input: { limit: 2, offset: 2 },
      command: "todo list --limit 2 --offset 2",
    },
  });
  const rest = await run([
    "list",
    "--input",
    JSON.stringify(r.envelope!.next!.input),
  ]);
  expect(rest.envelope?.data.todos.map((t: any) => t.id)).toEqual([3]);
  expect(rest.envelope).not.toHaveProperty("next");
});

test("--fields keeps next", async () => {
  const r = await run(["list", "--limit", "1", "--fields", "total"]);
  expect(r.envelope?.data).toEqual({ total: 3 });
  expect(r.envelope?.next?.command).toBe("todo list --limit 1 --offset 1");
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
  expect(r.envelope?.error?.code).toBe("OUTPUT_INVALID");
});
