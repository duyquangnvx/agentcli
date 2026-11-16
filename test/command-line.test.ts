import { expect, test } from "vitest";
import { z } from "zod";
import type { AnyCommand } from "../src/command.ts";
import { commandLineOf } from "../src/command-line.ts";
import { createCli, defineCommand } from "../src/index.ts";

const search = defineCommand({
  description: "Search.",
  input: z.object({ q: z.string().describe("Query") }),
  output: z.array(z.string()),
  list: { limit: 1 },
  positionals: ["q"],
  examples: [{ input: { q: "a" } }],
  run: ({ cursor }, ctx) => (cursor ? ["second"] : ctx.page(["first"], "1")),
});
const cli = createCli({ name: "x", version: "1.0.0", commands: { search } });

test("next command for a value that starts with a dash reruns", async () => {
  const first = await cli.run(["search", "--q", "--foo"]);
  const argv = first.next?.command.split(" ").slice(1) ?? [];
  expect((await cli.run(argv)).stdout).toBe('["second"]');
});

const roundTrips = (command: AnyCommand, input: Record<string, unknown>) => {
  const { values } = commandLineOf(command).parse(commandLineOf(command).render(input), "x");
  expect(command.input.parse(values)).toEqual(command.input.parse(input));
};

const todo = defineCommand({
  description: "Add.",
  input: z.object({
    title: z.string().describe("Title"),
    count: z.number().default(1).describe("Count"),
    urgent: z.boolean().default(false).describe("Urgent"),
    notify: z.boolean().default(true).describe("Notify"),
    tags: z.array(z.string()).default([]).describe("Tags"),
  }),
  positionals: ["title"],
  examples: [{ input: { title: "a" } }],
  run: (input) => input,
});

test.each([
  [
    "plain values",
    {
      title: "Buy milk",
      count: 3,
      urgent: true,
      notify: false,
      tags: ["a", "b c"],
    },
  ],
  ["defaults left out", { title: "x", count: 1, urgent: false, notify: true }],
  ["positional starting with a dash", { title: "-5" }],
  ["string that looks like a number", { title: "42" }],
])("round-trips %s", (_, input) => roundTrips(todo, input));

test("render puts a positional in place and leaves defaults out", () => {
  expect(commandLineOf(todo).render({ title: "Buy milk", count: 1, urgent: true })).toEqual([
    "Buy milk",
    "--urgent",
  ]);
});

const tagged = defineCommand({
  description: "Tag.",
  input: z.object({
    meta: z.unknown().optional().describe("Anything"),
    tags: z.array(z.string()).optional().describe("Tags"),
  }),
  examples: [{ input: {} }],
  run: (input) => input,
});

test("a json field holding a string round-trips as a string", () =>
  roundTrips(tagged, { meta: "123" }));

test("an array item that looks like a JSON array round-trips unchanged", () =>
  roundTrips(tagged, { tags: ["[wip]", '["a"]'] }));

test("an empty array round-trips as empty, not missing", () => roundTrips(tagged, { tags: [] }));

test("a plain array still renders as repeated flags", () => {
  expect(commandLineOf(tagged).render({ tags: ["a", "b"] })).toEqual([
    "--tags",
    "a",
    "--tags",
    "b",
  ]);
});

test("a json field holding an array round-trips whole", () => roundTrips(tagged, { meta: [1, 2] }));

const parsed = (command: AnyCommand, argv: string[]) =>
  commandLineOf(command).parse(argv, "x").values;

test.each([
  ["comma-separated", ["--tags", "home,food"]],
  ["repeated", ["--tags", "home", "--tags", "food"]],
  ["comma and space", ["--tags", "home, food"]],
  ["inline", ["--tags=home,food"]],
])("an array flag reads %s items", (_, argv) =>
  expect(parsed(todo, ["x", ...argv]).tags).toEqual(["home", "food"]),
);

test("an item holding a comma is passed as a JSON array", () =>
  expect(parsed(todo, ["x", "--tags", '["a,b"]']).tags).toEqual(["a,b"]));

test.each([
  ["a comma", ["a,b", "c"]],
  ["surrounding spaces", [" a ", "b"]],
  ["an empty item", ["", "b"]],
])("an array item with %s round-trips unchanged", (_, tags) => roundTrips(tagged, { tags }));

test("an item holding a comma renders as one JSON array", () =>
  expect(commandLineOf(tagged).render({ tags: ["a,b", "c"] })).toEqual(["--tags", '["a,b","c"]']));

const numbered = defineCommand({
  description: "Pick.",
  input: z.object({
    ids: z.array(z.number()).optional().describe("Ids"),
    words: z.array(z.string()).optional().describe("Words"),
  }),
  positionals: ["words"],
  examples: [{ input: {} }],
  run: (input) => input,
});

test("a number array flag splits on commas", () =>
  expect(parsed(numbered, ["--ids", "1,2"]).ids).toEqual([1, 2]));

test("a positional array value keeps its comma", () =>
  expect(parsed(numbered, ["a,b", "c"]).words).toEqual(["a,b", "c"]));

const dated = defineCommand({
  description: "Date.",
  input: z.object({
    due: z
      .union([z.iso.date(), z.iso.datetime({ offset: true }), z.literal("none")])
      .optional()
      .describe("Due date"),
  }),
  examples: [{ input: { due: "2026-12-01" } }],
  run: (input) => input,
});

test("a union of string schemas takes a bare value", () => {
  expect(parsed(dated, ["--due", "2026-12-01"])).toEqual({ due: "2026-12-01" });
  expect(commandLineOf(dated).render({ due: "2026-12-01" })).toEqual(["--due", "2026-12-01"]);
});

test.each(["2026-12-01", "2026-12-01T13:00:00+07:00", "none"])(
  "a union of string schemas round-trips %s",
  (due) => roundTrips(dated, { due }),
);

test("help names a union of string schemas as a string", async () => {
  const cli = createCli({ name: "x", version: "1.0.0", commands: { dated } });
  const { stdout } = await cli.run(["dated", "--help"]);
  expect(stdout).toContain("--due <string>");
  expect(stdout).toContain("x dated --due 2026-12-01");
});
