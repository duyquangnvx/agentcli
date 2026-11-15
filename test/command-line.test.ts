import { expect, test } from "vitest";
import { z } from "zod";
import type { AnyCommand } from "../src/command.js";
import { commandLineOf } from "../src/command-line.js";
import { createCli, defineCommand } from "../src/index.js";

const search = defineCommand({
  description: "Search.",
  input: z.object({
    q: z.string().describe("Query"),
    offset: z.number().int().default(0).describe("Skip"),
  }),
  positionals: ["q"],
  examples: [{ input: { q: "a" } }],
  run: (input, ctx) =>
    input.offset === 0
      ? ctx.truncated(["first"], { ...input, offset: 1 })
      : ["second"],
});
const cli = createCli({ name: "x", version: "1.0.0", commands: { search } });

test("next command for a value that starts with a dash reruns", async () => {
  const first = await cli.run(["search", "--q", "--foo"]);
  const argv = first.envelope!.next!.command.split(" ").slice(1);
  expect((await cli.run(argv)).envelope).toEqual({
    ok: true,
    data: ["second"],
  });
});

const roundTrips = (command: AnyCommand, input: Record<string, unknown>) => {
  const { values } = commandLineOf(command).parse(
    commandLineOf(command).render(input),
    "x",
  );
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
  expect(
    commandLineOf(todo).render({ title: "Buy milk", count: 1, urgent: true }),
  ).toEqual(["Buy milk", "--urgent"]);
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

test("an empty array round-trips as empty, not missing", () =>
  roundTrips(tagged, { tags: [] }));

test("a plain array still renders as repeated flags", () => {
  expect(commandLineOf(tagged).render({ tags: ["a", "b"] })).toEqual([
    "--tags",
    "a",
    "--tags",
    "b",
  ]);
});

test("a json field holding an array round-trips whole", () =>
  roundTrips(tagged, { meta: [1, 2] }));
