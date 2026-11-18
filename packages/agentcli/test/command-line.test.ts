import { expect, test } from "vitest";
import { z } from "zod";
import { type CommandTree, createCli, defineCommand } from "../src/index.ts";

const echo = <I extends z.ZodObject>(
  input: I,
  positionals: readonly (keyof z.input<I> & string)[] = [],
  example: z.input<I> = {} as z.input<I>,
) =>
  defineCommand({
    description: "Return the input it was called with.",
    input,
    positionals,
    examples: [{ input: example }],
    run: (values): unknown => values,
  });

const add = echo(
  z.object({
    title: z.string().describe("Title"),
    count: z.number().default(1).describe("Count"),
    urgent: z.boolean().default(false).describe("Urgent"),
    meta: z.object({ a: z.number() }).optional().describe("Metadata"),
  }),
  ["title"],
  { title: "A" },
);
const list = echo(z.object({ all: z.boolean().default(false).describe("Include done ones") }));
const tagged = echo(
  z.object({
    tags: z.array(z.string()).optional().describe("Tags"),
    ids: z.array(z.number()).optional().describe("Ids"),
    words: z.array(z.string()).optional().describe("Words"),
  }),
  ["words"],
);
const dated = echo(
  z.object({
    due: z
      .union([z.iso.date(), z.iso.datetime({ offset: true }), z.literal("none")])
      .optional()
      .describe("Due date"),
  }),
);
const done = echo(z.object({ id: z.number().describe("Id") }), ["id"], { id: 1 });

const cli = createCli({
  name: "todo",
  version: "1.0.0",
  commands: { add, list, tagged, dated, done, issue: { create: list } },
});
const data = async (argv: string[]) => {
  const r = await cli.run(argv);
  expect(r.error).toBeUndefined();
  return r.data;
};

test("--flag=value sets a flag", async () => {
  expect(await data(["add", "--title=A"])).toMatchObject({ title: "A" });
});

test("--no-<flag> sets a boolean false, and --flag=false does too", async () => {
  expect(await data(["add", "A", "--urgent", "--no-urgent"])).toMatchObject({ urgent: false });
  expect(await data(["list", "--all=false"])).toEqual({ all: false });
  expect(await data(["list", "--no-all"])).toEqual({ all: false });
});

test("--json before the command name is accepted", async () => {
  expect(await data(["--json", "list", "--all"])).toEqual({ all: true });
});

test("a numeric flag value is a number, and an object flag takes inline JSON", async () => {
  expect(await data(["add", "A", "--count", "3", "--meta", '{"a":1}'])).toEqual({
    title: "A",
    count: 3,
    urgent: false,
    meta: { a: 1 },
  });
});

test("a nested command runs by its path", async () => {
  expect(await data(["issue", "create", "--all"])).toEqual({ all: true });
});

test("an unknown flag fails exit 2 as UNKNOWN_FLAG", async () => {
  const r = await cli.run(["add", "A", "--priorty", "high"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({ code: "UNKNOWN_FLAG", hint: expect.stringMatching(/--title/) });
});

test("an unknown command fails exit 2 as UNKNOWN_COMMAND", async () => {
  const r = await cli.run(["lst"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "UNKNOWN_COMMAND",
    message: 'Unknown command "todo lst".',
  });
});

test("an unquoted multi-word positional fails as UNEXPECTED_ARGUMENT", async () => {
  const r = await cli.run(["add", "Buy", "milk"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNEXPECTED_ARGUMENT");
});

test("a short flag is an unknown flag, and the hint says a dashed value goes after --", async () => {
  for (const flag of ["-y", "-Y"]) {
    const r = await cli.run(["add", flag]);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "UNKNOWN_FLAG",
      hint: expect.stringMatching(/after --/),
    });
  }
});

test("a negative number is a positional value", async () => {
  expect(await data(["done", "-3"])).toEqual({ id: -3 });
});

test("a value after -- is a positional, even when it looks like a flag or a switch value", async () => {
  expect(await data(["add", "--", "-y"])).toMatchObject({ title: "-y" });
  expect(await data(["add", "--", "true"])).toMatchObject({ title: "true" });
});

test("a flag's value that looks like a flag is taken as the value", async () => {
  expect(await data(["add", "--title", "--json"])).toMatchObject({ title: "--json" });
});

test("a flag missing its value fails exit 2 as MISSING_VALUE", async () => {
  const r = await cli.run(["add", "A", "--count"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("MISSING_VALUE");
});

test("a switch followed by true or false fails, naming the switch's forms, and runs nothing", async () => {
  let runs = 0;
  const counted = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      list: defineCommand({
        description: "Count calls.",
        input: z.object({ all: z.boolean().default(false).describe("All") }),
        examples: [{ input: {} }],
        run: () => ++runs,
      }),
    },
  });
  expect((await counted.run(["list", "--all", "false"])).error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--all takes no value: write --all, or --all=false.",
  });
  expect((await counted.run(["list", "--json", "true"])).error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--json takes no value: write --json, or --json=false.",
  });
  expect(runs).toBe(0);
});

test("a global switch before the command is judged by the word right after it", async () => {
  const r = await cli.run(["--json", "false", "list"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--json takes no value: write --json, or --json=false.",
  });
  expect(await data(["--json", "add", "false"])).toMatchObject({ title: "false" });
});

test.each([
  ["comma-separated", ["--tags", "home,food"]],
  ["repeated", ["--tags", "home", "--tags", "food"]],
  ["comma and space", ["--tags", "home, food"]],
  ["inline", ["--tags=home,food"]],
])("an array flag reads %s items", async (_, argv) => {
  expect(await data(["tagged", ...argv])).toEqual({ tags: ["home", "food"] });
});

test("an array flag whose value is a JSON array keeps commas inside items", async () => {
  expect(await data(["tagged", "--tags", '["a,b"]'])).toEqual({ tags: ["a,b"] });
});

test("a number array flag splits on commas", async () => {
  expect(await data(["tagged", "--ids", "1,2"])).toEqual({ ids: [1, 2] });
});

test("a positional array keeps commas in its values", async () => {
  expect(await data(["tagged", "a,b", "c"])).toEqual({ words: ["a,b", "c"] });
});

test("a union of string schemas takes a bare value", async () => {
  expect(await data(["dated", "--due", "2026-12-01"])).toEqual({ due: "2026-12-01" });
});

const examplesOf = (commands: CommandTree) => () =>
  createCli({ name: "x", version: "1.0.0", commands });

const roundTripping = (
  input: z.ZodObject,
  positionals: string[],
  example: Record<string, unknown>,
) =>
  examplesOf({
    go: defineCommand({
      description: "Go.",
      input,
      positionals,
      examples: [{ input: example }],
      run: () => null,
    }),
  });

const fields = z.object({
  title: z.string().optional().describe("Title"),
  count: z.number().default(1).describe("Count"),
  urgent: z.boolean().default(false).describe("Urgent"),
  notify: z.boolean().default(true).describe("Notify"),
  meta: z.unknown().optional().describe("Anything"),
  tags: z.array(z.string()).optional().describe("Tags"),
  due: z
    .union([z.iso.date(), z.literal("none")])
    .optional()
    .describe("Due"),
});

test.each([
  [
    "plain values",
    { title: "Buy milk", count: 3, urgent: true, notify: false, tags: ["a", "b c"] },
  ],
  ["values equal to their default", { title: "x", count: 1, urgent: false, notify: true }],
  ["a positional starting with a dash", { title: "-5" }],
  ["a string that looks like a number", { title: "42" }],
  ["a json field holding a string", { meta: "123" }],
  ["a json field holding an array", { meta: [1, 2] }],
  ["array items that look like JSON arrays", { tags: ["[wip]", '["a"]'] }],
  ["an empty array", { tags: [] }],
  ["items holding a comma", { tags: ["a,b", "c"] }],
  ["items with surrounding spaces", { tags: [" a ", "b"] }],
  ["an empty item", { tags: ["", "b"] }],
  ["union-of-strings values", { due: "none" }],
])("an example with %s survives its Command Line", (_, example) => {
  expect(roundTripping(fields, ["title"], example)).not.toThrow();
});
