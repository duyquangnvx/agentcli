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
    items: z
      .array(z.object({ id: z.number() }))
      .optional()
      .describe("Items"),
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
const pick = echo(
  z.object({
    id: z.int().optional().describe("Id"),
    ids: z.array(z.int()).optional().describe("Ids"),
  }),
  ["id"],
);

const cli = createCli({
  name: "todo",
  version: "1.0.0",
  commands: { add, list, tagged, dated, done, pick, issue: { create: list } },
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
  expect(await data(["list", "--all=false"])).toEqual({ all: false });
  expect(await data(["list", "--no-all"])).toEqual({ all: false });
});

test("a scalar flag given twice fails exit 2 as REPEATED_FLAG, naming the flag, and runs nothing", async () => {
  const r = await cli.run(["add", "--title", "A", "--title", "B"]);
  expect(r.exitCode).toBe(2);
  expect(r.data).toBeUndefined();
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: '--title is given more than once for "todo add".',
  });
});

test.each([
  ["--urgent", "--no-urgent"],
  ["--urgent", "--urgent"],
  ["--urgent=false", "--urgent"],
])("a switch given twice (%s %s) fails as REPEATED_FLAG", async (first, second) => {
  const r = await cli.run(["add", "A", first, second]);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: '--urgent is given more than once for "todo add".',
  });
});

test("an object flag given twice fails, and the hint says to put every field in one JSON object", async () => {
  const r = await cli.run(["add", "A", "--meta", '{"a":1}', "--meta", '{"a":2}']);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: '--meta is given more than once for "todo add".',
    hint: "Give --meta once, with every field in one JSON object.",
  });
});

test.each([
  [["list", "--json", "--json"], "--json"],
  [["--json", "list", "--json"], "--json"],
  [["list", "--fields", "all", "--fields", "all"], "--fields"],
  [["list", "--input", "{}", "--input", "{}"], "--input"],
])("a global flag given twice fails as REPEATED_FLAG (%j)", async (argv, flag) => {
  const r = await cli.run(argv);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: `${flag} is given more than once for "todo list".`,
  });
});

test.each([
  ["positional first", ["add", "A", "--title", "B"]],
  ["flag first", ["add", "--title", "B", "A"]],
])("a field given as a positional and as its flag fails as REPEATED_FLAG (%s)", async (_, argv) => {
  const r = await cli.run(argv);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: '--title is given more than once for "todo add", as a positional and as a flag.',
    hint: "Give title once: as positional 1, or as --title.",
    details: { flag: "--title" },
  });
});

test("an array positional and its array flag merge, the flag's items first", async () => {
  expect(await data(["tagged", "a", "--words", "b"])).toEqual({ words: ["b", "a"] });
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

test.each(["0x1", "1e0", " 1", "+1", "01", "1.0", ""])(
  "an integer flag refuses %j, naming the flag and the decimal form it expects",
  async (word) => {
    const r = await cli.run(["pick", "--id", word]);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "INVALID_INPUT",
      details: {
        issues: [
          {
            flag: "--id",
            path: "id",
            message: `expects a whole number in decimal digits, got ${JSON.stringify(word)}`,
          },
        ],
      },
    });
  },
);

test.each([
  ["-0.5", -0.5],
  ["1.5e3", 1500],
  ["1e+21", 1e21],
  ["0", 0],
  ["-0", -0],
])("a number flag reads %j as a JSON number", async (word, value) => {
  expect(await data(["add", "A", "--count", word])).toMatchObject({ count: value });
});

test.each(["0x2", " 2", "+2", ".5", "2.", "02", "Infinity", "NaN"])(
  "a number flag refuses %j, naming the JSON form it expects",
  async (word) => {
    const r = await cli.run(["add", "A", "--count", word]);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "INVALID_INPUT",
      message: `Invalid input: --count: expects a number written as JSON, got ${JSON.stringify(word)}.`,
    });
  },
);

test("an integer is a negative positional, and each item of an integer array is checked", async () => {
  expect(await data(["pick", "-7", "--ids", "1,2"])).toEqual({ id: -7, ids: [1, 2] });
  const r = await cli.run(["pick", "--ids", "1,0x2"]);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    details: {
      issues: [
        {
          flag: "--ids",
          path: "ids.1",
          message: 'expects a whole number in decimal digits, got "0x2"',
        },
      ],
    },
  });
});

test("a word outside the grammar is refused even when the schema would catch it", async () => {
  const caught = echo(z.object({ n: z.int().catch(0).describe("N") }), [], { n: 1 });
  const app = createCli({ name: "x", version: "1.0.0", commands: { caught } });
  const r = await app.run(["caught", "--n", "0x5"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.message).toBe(
    'Invalid input: --n: expects a whole number in decimal digits, got "0x5".',
  );
});

test("a string inside a JSON array flag keeps the schema's message, since the caller wrote JSON", async () => {
  const r = await cli.run(["pick", "--ids", '["0x1"]']);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    details: { issues: [{ path: "ids.0", message: expect.stringContaining("expected number") }] },
  });
});

test("a string from --input in a number field keeps the schema's message", async () => {
  const r = await cli.run(["pick", "--input", '{"id":"0x1"}']);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    details: {
      issues: [{ flag: "--id", path: "id", message: expect.stringContaining("expected number") }],
    },
  });
});

test("a union of an integer and a number reads as a number", async () => {
  const either = echo(z.object({ n: z.union([z.int(), z.number()]).describe("N") }), [], { n: 1 });
  const app = createCli({ name: "x", version: "1.0.0", commands: { either } });
  expect((await app.run(["either", "--n", "1.5"])).data).toEqual({ n: 1.5 });
  expect((await app.run(["either", "--n", "0x2"])).error?.message).toBe(
    'Invalid input: --n: expects a number written as JSON, got "0x2".',
  );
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

test("an array positional splits on commas and trims its items, as an array flag does", async () => {
  expect(await data(["tagged", "a, b", "c"])).toEqual({ words: ["a", "b", "c"] });
});

test("an array positional whose value is a JSON array keeps commas inside items", async () => {
  expect(await data(["tagged", '["a,b"]', "c"])).toEqual({ words: ["a,b", "c"] });
});

test("an array positional of objects keeps the commas of its JSON", async () => {
  const items = echo(
    z.object({
      items: z.array(z.object({ id: z.number(), tag: z.string() })).describe("Items"),
    }),
    ["items"],
    { items: [{ id: 1, tag: "a" }] },
  );
  const objects = createCli({ name: "x", version: "1.0.0", commands: { items } });
  const r = await objects.run(["items", '{"id":1,"tag":"a,b"}', '{"id":2,"tag":"c"}']);
  expect(r.data).toEqual({
    items: [
      { id: 1, tag: "a,b" },
      { id: 2, tag: "c" },
    ],
  });
});

test("a scalar positional keeps its commas", async () => {
  expect(await data(["add", "milk, eggs"])).toMatchObject({ title: "milk, eggs" });
});

test("an array positional of comma-separated keys dry-runs as one word per key", async () => {
  const bulkUpdate = defineCommand({
    description: "Update several issues.",
    input: z.object({
      keys: z.array(z.string()).describe("Issue keys"),
      status: z.string().describe("New status"),
    }),
    output: z.record(z.string(), z.unknown()),
    positionals: ["keys"],
    effect: "write",
    examples: [{ input: { keys: ["TMTE-1"], status: "done" } }],
    plan: (input) => input,
    apply: (changes) => changes,
  });
  const ztask = createCli({
    name: "ztask",
    version: "1.0.0",
    commands: { issue: { "bulk-update": bulkUpdate } },
  });
  const r = await ztask.run([
    "issue",
    "bulk-update",
    "TMTE-157,TMTE-158",
    "--status",
    "done",
    "--dry-run",
  ]);
  expect(r.data).toEqual({ keys: ["TMTE-157", "TMTE-158"], status: "done" });
  expect(r.dryRun?.command).toBe("ztask issue bulk-update TMTE-157 TMTE-158 --status done");
});

const ARRAY_FORMS_HINT =
  "--tags takes several values: repeat it (--tags a --tags b), separate them with commas (--tags a,b), or pass a JSON array for an item holding a comma (--tags '[\"a,b\"]'); put -- before a word that is a positional.";

test.each([
  ["after a value", ["--tags", "home", "food"]],
  ["after an inline value", ["--tags=home", "food"]],
])(
  "a word right after an array flag's value fails, naming the flag's forms (%s)",
  async (_, argv) => {
    const r = await cli.run(["tagged", ...argv]);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "UNEXPECTED_ARGUMENT",
      message: 'Unexpected argument "food" for "todo tagged".',
      hint: ARRAY_FORMS_HINT,
    });
  },
);

test("a word after an array flag of objects names only the forms that keep its commas", async () => {
  const r = await cli.run(["tagged", "--items", '{"id":1}', "food"]);
  expect(r.error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--items takes several values: repeat it (--items <json> --items <json>), or pass one JSON array (--items '[<json>,<json>]'); put -- before a word that is a positional.",
  });
});

test("a word after an array flag is a positional after --, or after another flag", async () => {
  expect(await data(["tagged", "--tags", "home", "--", "food"])).toEqual({
    tags: ["home"],
    words: ["food"],
  });
  expect(await data(["tagged", "--tags", "home", "--json", "food"])).toEqual({
    tags: ["home"],
    words: ["food"],
  });
});

test("a word after an array flag fails as JSON when --json follows it", async () => {
  const r = await cli.run(["tagged", "--tags", "home", "food", "--json"], { isTTY: true });
  expect(JSON.parse(r.stderr)).toMatchObject({ error: { code: "UNEXPECTED_ARGUMENT" } });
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

test("a flag typo hints the close spelling", async () => {
  expect((await cli.run(["add", "A", "--titel", "B"])).error?.hint).toBe("Did you mean --title?");
});

test("a command typo hints the close name, also after help", async () => {
  for (const argv of [["lst"], ["help", "lst"]]) {
    const r = await cli.run(argv);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({ code: "UNKNOWN_COMMAND", hint: 'Did you mean "list"?' });
  }
  expect((await cli.run(["issue", "creat"])).error?.hint).toBe('Did you mean "issue create"?');
});

test("a command with no close name lists the available ones", async () => {
  expect((await cli.run(["zzzzzz"])).error?.hint).toMatch(/^Available: add, list, /);
});

test("--output, --format and -o hint --json and say piped output is already JSON", async () => {
  for (const flag of ["--output", "--format", "-o"]) {
    const r = await cli.run(["list", flag, "json"]);
    expect(r.error?.code).toBe("UNKNOWN_FLAG");
    expect(r.error?.hint).toMatch(/^Did you mean --json\? Piped output is already JSON\./);
  }
});

test("a close spelling is named before the synonym, without the JSON sentence", async () => {
  const shaped = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      draw: echo(z.object({ form: z.string().optional().describe("Shape") })),
    },
  });
  expect((await shaped.run(["draw", "--format", "json"])).error?.hint).toBe(
    "Did you mean --form or --json?",
  );
});

test("a synonym of a flag the command does not take hints the valid flags", async () => {
  for (const flag of ["--yes", "--force", "-f", "--max", "--per-page", "-n"]) {
    expect((await cli.run(["list", flag])).error?.hint).toMatch(/^Valid flags: --all, /);
  }
});

test("-h followed by true or false fails as --help does", async () => {
  for (const argv of [
    ["add", "-h", "false"],
    ["-h", "false", "add"],
    ["-h", "true"],
  ]) {
    expect((await cli.run(argv)).error).toMatchObject({
      code: "UNEXPECTED_ARGUMENT",
      hint: "--help takes no value: write --help, or --help=false.",
    });
  }
});

test("a usage error without a hint of its own gets the command's usage line", async () => {
  const usage = 'Usage: todo add <title> [flags]. Run "todo add --help" for flags and examples.';
  expect((await cli.run(["add"])).error?.hint).toBe(usage);
  expect((await cli.run(["add", "x", "--count"])).error).toMatchObject({
    code: "MISSING_VALUE",
    hint: usage,
  });
});

test("a synonym whose flag the command lacks hints the valid flags, not a lookalike", async () => {
  const lookalikes = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      draw: echo(
        z.object({
          tag: z.string().optional().describe("Tag"),
          form: z.string().optional().describe("Shape"),
        }),
      ),
    },
  });
  for (const argv of [["--max", "5"], ["--force"], ["-f"], ["-n", "5"]]) {
    expect((await lookalikes.run(["draw", ...argv])).error?.hint).toMatch(/^Valid flags: --tag, /);
  }
});

test("a nullable string field is a string flag: its value is taken verbatim, and null comes only from --input", async () => {
  const named = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      tag: echo(z.object({ name: z.string().nullable().describe("Name") }), [], { name: "a" }),
    },
  });
  for (const word of ["123", "false", "null"]) {
    expect((await named.run(["tag", "--name", word])).data).toEqual({ name: word });
  }
  expect((await named.run(["tag", "--input", "-"], { stdin: '{"name":null}' })).data).toEqual({
    name: null,
  });
  expect((await named.run(["tag", "--help"])).stdout).toMatch(/^ {2}--name <string> +Name/m);
});

test("an example with a null string field is a createCli issue, since no flag spells null", () => {
  const commands = {
    tag: echo(z.object({ name: z.string().nullable().describe("Name") }), [], { name: null }),
  };
  expect(() => createCli({ name: "x", version: "1.0.0", commands })).toThrow(
    /tag: Example 1 does not survive its command line: --name parses back as 'null'/,
  );
});
