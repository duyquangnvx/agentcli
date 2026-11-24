import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const Todo = z.object({ id: z.number().int(), title: z.string(), done: z.boolean() });
const milk = { id: 1, title: "Buy milk", done: false };
const todos = [milk, { id: 2, title: "File taxes", done: true }];
let runs = 0;

const cli = createCli({
  name: "todo",
  version: "1.0.0",
  commands: {
    list: defineCommand({
      description: "List todos.",
      input: z.object({}),
      output: z.array(Todo),
      examples: [{ input: {} }],
      run: () => {
        runs++;
        return todos;
      },
      render: (items) => items.map((t) => t.title).join("\n"),
    }),
    show: defineCommand({
      description: "Show a todo.",
      input: z.object({}),
      output: Todo,
      examples: [{ input: {} }],
      run: () => milk,
    }),
  },
});

test("--fields keeps only the named paths, per item of an array", async () => {
  expect((await cli.run(["list", "--fields", "id,title"])).data).toEqual([
    { id: 1, title: "Buy milk" },
    { id: 2, title: "File taxes" },
  ]);
  expect((await cli.run(["show", "--fields", "title"])).data).toEqual({ title: "Buy milk" });
});

test("--fields naming a path outside the output schema fails UNKNOWN_FIELD before the command runs", async () => {
  const before = runs;
  const r = await cli.run(["list", "--fields", "titel"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNKNOWN_FIELD");
  expect(r.error?.hint).toMatch(/\btitle\b/);
  expect((await cli.run(["list", "--fields", "idd"])).error?.hint).toMatch(/\bid\b/);
  expect((await cli.run(["list", "--fields", "todos.id"])).error?.code).toBe("UNKNOWN_FIELD");
  expect((await cli.run(["list", "--fields", "id.x"])).error?.code).toBe("UNKNOWN_FIELD");
  expect(runs).toBe(before);
});

test("--fields leaves paths under an open part of the output schema unchecked and projects them", async () => {
  const open = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      union: defineCommand({
        description: "Union.",
        input: z.object({}),
        output: z.union([z.object({ a: z.number() }), z.record(z.string(), z.number())]),
        examples: [{ input: {} }],
        run: () => ({ b: 1, c: 2 }),
      }),
      loose: defineCommand({
        description: "Loose.",
        input: z.object({}),
        output: z.looseObject({ a: z.object({ x: z.number() }) }),
        examples: [{ input: {} }],
        run: () => ({ a: { x: 1 }, b: { y: 2, z: 3 } }),
      }),
    },
  });
  expect((await open.run(["union", "--fields", "b"])).data).toEqual({ b: 1 });
  expect((await open.run(["loose", "--fields", "b.y"])).data).toEqual({ b: { y: 2 } });
});

test("--fields on a TTY shows the projection instead of the command's rendering", async () => {
  const r = await cli.run(["list", "--fields", "id"], { isTTY: true });
  expect(JSON.parse(r.stdout)).toEqual([{ id: 1 }, { id: 2 }]);
});

test("command help names --fields; root help says it is not checked in a dry run", async () => {
  expect((await cli.run(["list", "--help"])).stdout).toMatch(
    /--fields <value> {2,}Comma-separated dot-paths to keep in the result/,
  );
  expect((await cli.run([])).stdout).toMatch(/--fields <value> {2,}.*not checked in a dry run/);
});

test("--fields accepts a path any branch of a union takes, merged at every depth", async () => {
  const union = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      get: defineCommand({
        description: "Union of nested objects.",
        input: z.object({}),
        output: z.union([
          z.object({ data: z.object({ id: z.number() }) }),
          z.object({ data: z.object({ name: z.string() }) }),
        ]),
        examples: [{ input: {} }],
        run: () => ({ data: { id: 1 } }),
      }),
    },
  });
  expect((await union.run(["get", "--fields", "data.id"])).data).toEqual({ data: { id: 1 } });
  expect((await union.run(["get", "--fields", "data.name"])).exitCode).toBe(0);
  expect((await union.run(["get", "--fields", "data.idd"])).error?.code).toBe("UNKNOWN_FIELD");
});

test("--fields checks the items of a tuple as it does an array's", async () => {
  const tuple = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      pair: defineCommand({
        description: "A tuple.",
        input: z.object({}),
        output: z.tuple([z.object({ id: z.number() })]),
        examples: [{ input: {} }],
        run: (): [{ id: number }] => [{ id: 1 }],
      }),
    },
  });
  expect((await tuple.run(["pair", "--fields", "id"])).data).toEqual([{ id: 1 }]);
  expect((await tuple.run(["pair", "--fields", "typo"])).error?.code).toBe("UNKNOWN_FIELD");
});
