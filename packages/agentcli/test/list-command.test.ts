import { expect, test } from "vitest";
import { z } from "zod";

import { BUG_HINT } from "../src/errors.ts";
import { createCli, defineCommand } from "../src/index.ts";

const items = defineCommand({
  description: "List items.",
  input: z.object({ tag: z.string().optional().describe("Only items with this tag") }),
  output: z.array(z.unknown()),
  list: { limit: 5 },
  examples: [{ input: {} }],
  run: (input) => [input],
});
const cli = createCli({ name: "x", version: "1.0.0", commands: { items } });

test("a List Command gets the declared limit unless --limit overrides it", async () => {
  expect((await cli.run(["items"])).data).toEqual([{ limit: 5 }]);
  expect((await cli.run(["items", "--limit", "3"])).data).toEqual([{ limit: 3 }]);
});

test("--limit below 1 or not an integer is a usage error", async () => {
  for (const limit of ["0", "1.5"]) {
    const r = await cli.run(["items", "--limit", limit]);
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("INVALID_INPUT");
  }
});

test.each(["--limit", "--cursor"])("%s given twice fails as REPEATED_FLAG", async (flag) => {
  const r = await cli.run(["items", flag, "3", flag, "4"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: `${flag} is given more than once for "x items".`,
  });
});

test("--cursor reaches run, and is undefined without it", async () => {
  expect((await cli.run(["items", "--cursor", "abc"])).data).toEqual([{ limit: 5, cursor: "abc" }]);
  expect((await cli.run(["items"])).data).toEqual([{ limit: 5 }]);
});

const listing = (limit: number, returned: number) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({}),
        output: z.array(z.number()),
        list: { limit },
        examples: [{ input: {} }],
        run: (input) => {
          input.limit = returned;
          return Array.from({ length: returned }, (_, i) => i);
        },
      }),
    },
  });

test("returning more items than the limit fails as OUTPUT_INVALID, even if run raised input.limit", async () => {
  const r = await listing(5, 4).run(["items", "--limit", "3"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "OUTPUT_INVALID",
    message: '"x items" returned 4 items, more than its limit of 3.',
    details: { limit: 3, returned: 4 },
  });
  expect((await listing(5, 5).run(["items"])).data).toEqual([0, 1, 2, 3, 4]);
});

const paged = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    items: defineCommand({
      description: "List items.",
      input: z.object({ tag: z.string().optional().describe("Only items with this tag") }),
      output: z.array(z.object({ id: z.number(), name: z.string() })),
      list: { limit: 2 },
      examples: [{ input: {} }],
      run: ({ cursor }, ctx) => {
        ctx.log("fetching");
        return cursor === "c2"
          ? [{ id: 3, name: "c" }]
          : ctx.page(
              [
                { id: 1, name: "a" },
                { id: 2, name: "b" },
              ],
              "c2",
            );
      },
    }),
  },
});

test("ctx.page ends stderr with next, the call that continues and its cursor", async () => {
  const r = await paged.run(["items"]);
  expect(r.data).toEqual([
    { id: 1, name: "a" },
    { id: 2, name: "b" },
  ]);
  expect(r.stderr).toBe('fetching\n{"next":{"command":"x items --cursor c2","cursor":"c2"}}');
  expect(r.next).toEqual({ command: "x items --cursor c2", cursor: "c2" });
});

test("returning a plain array prints no next", async () => {
  const r = await paged.run(["items", "--cursor", "c2"]);
  expect(r.data).toEqual([{ id: 3, name: "c" }]);
  expect(r.next).toBeUndefined();
  expect(r.stderr).toBe("fetching");
});

test("next spells the input as it was given, not as the input schema transformed it", async () => {
  const transformed = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({ q: z.string().transform(Number).describe("A number, as text") }),
        output: z.array(z.number()),
        list: { limit: 2 },
        examples: [{ input: { q: "2" } }],
        run: ({ q }, ctx) => ctx.page([q], "c2"),
      }),
    },
  });
  const r = await transformed.run(["items", "--q", "2"]);
  expect(r.exitCode).toBe(0);
  expect(r.next).toEqual({ command: "x items --q 2 --cursor c2", cursor: "c2" });
});

test("next keeps the call's flags, --fields and an explicit --json, so the next page reads the same", async () => {
  const r = await paged.run(["items", "--tag", "a", "--fields", "id", "--json"], { isTTY: true });
  expect(r.data).toEqual([{ id: 1 }, { id: 2 }]);
  expect(r.next?.command).toBe("x items --tag a --cursor c2 --fields id --json");
  expect((await paged.run(["items", "--fields", "id, name"])).next?.command).toBe(
    "x items --cursor c2 --fields id,name",
  );
});

test("next carries the fields --input gave as flags", async () => {
  const r = await paged.run(["items", "--input", '{"tag":"a b"}']);
  expect(r.next?.command).toBe("x items --tag 'a b' --cursor c2");
});

test("on a TTY next is written to stderr as more: <command>", async () => {
  const r = await paged.run(["items", "--limit", "2"], { isTTY: true });
  expect(r.stdout).not.toMatch(/more:/);
  expect(r.stderr).toBe("fetching\nmore: x items --limit 2 --cursor c2");
});

test("a cursor that starts with a dash still continues the call", async () => {
  const dashed = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({ q: z.string().optional().describe("Query") }),
        output: z.array(z.unknown()),
        list: { limit: 2 },
        examples: [{ input: {} }],
        run: (input, ctx) => (input.cursor ? [input] : ctx.page([], "--foo")),
      }),
    },
  });
  const first = await dashed.run(["items", "--q", "--bar"]);
  expect(first.next?.command).toBe("x items --q --bar --cursor --foo");
  const words = first.next?.command.split(" ").slice(1) ?? [];
  expect((await dashed.run(words)).data).toEqual([{ q: "--bar", limit: 2, cursor: "--foo" }]);
});

const invalid = (...lines: string[]) =>
  new Error(["Invalid command definitions:", ...lines.map((line) => `  ${line}`)].join("\n"));

// The @ts-expect-error lines are assertions too: typecheck fails if one stops being an error.
test("only a read command with an array output may be a List Command", () => {
  const writes = defineCommand({
    description: "x",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 5 },
    examples: [{ input: {} }],
    // @ts-expect-error a List Command only reads
    effect: "write",
    run: () => [],
  });
  const object = defineCommand({
    description: "x",
    input: z.object({}),
    output: z.object({}),
    // @ts-expect-error a List Command's output is an array
    list: { limit: 5 },
    examples: [{ input: {} }],
    run: () => ({}),
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { writes, object } })).toThrow(
    invalid(
      'writes: A List Command must have effect "read".',
      "object: A List Command's output must be a z.array().",
    ),
  );
});

test("a List Command's own input may not declare limit or cursor", () => {
  const define = (shape: z.ZodRawShape) =>
    defineCommand({
      description: "x",
      input: z.object(shape),
      output: z.array(z.number()),
      list: { limit: 5 },
      examples: [{ input: {} }],
      run: () => [],
    });
  expect(() =>
    createCli({
      name: "x",
      version: "1.0.0",
      commands: {
        a: define({ limit: z.number().optional().describe("Mine") }),
        b: define({ cursor: z.string().optional().describe("Mine") }),
      },
    }),
  ).toThrow(
    invalid(
      'a: Input field "limit" is added by list; remove it from input.',
      'b: Input field "cursor" is added by list; remove it from input.',
    ),
  );
});

test("a declared limit must be an integer of at least 1", () => {
  const define = (limit: number) =>
    defineCommand({
      description: "x",
      input: z.object({}),
      output: z.array(z.number()),
      list: { limit },
      examples: [{ input: {} }],
      run: () => [],
    });
  for (const limit of [0, 1.5, Number.POSITIVE_INFINITY]) {
    expect(() =>
      createCli({ name: "x", version: "1.0.0", commands: { bad: define(limit) } }),
    ).toThrow(invalid(`bad: list.limit must be an integer of at least 1, got ${limit}.`));
  }
});

test("a command that does not compile is reported with the other commands' issues", () => {
  const bad = defineCommand({
    description: "x",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 0 },
    examples: [{ input: {} }],
    run: () => [],
  });
  const blank = defineCommand({
    description: " ",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { bad, blank } })).toThrow(
    invalid(
      "bad: list.limit must be an integer of at least 1, got 0.",
      "blank: Command has no description.",
    ),
  );
});

test("an example with limit 0 is a createCli issue", () => {
  const zero = defineCommand({
    description: "x",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 5 },
    examples: [{ input: { limit: 0 } }],
    run: () => [],
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { zero } })).toThrow(
    "zero: Example 1 fails the input schema: limit:",
  );
});

test("help shows --limit with its default and --cursor, each described", async () => {
  const help = (await cli.run(["items", "--help"])).stdout;
  expect(help).toMatch(
    /\n {2}--limit <integer> +The maximum number of items to return; under --export, the total to write, 10000 by default \(default: 5\)\n/,
  );
  expect(help).toMatch(
    /\n {2}--cursor <string> +Where to continue, taken from a previous call's next\.cursor \(optional\)\n/,
  );
});

test("--schema marks a List Command with list: { limit } and describes limit and cursor", async () => {
  const schema = JSON.parse((await cli.run(["items", "--schema"])).stdout);
  expect(schema.list).toEqual({ limit: 5 });
  expect(schema.input.properties.limit).toMatchObject({
    type: "integer",
    minimum: 1,
    default: 5,
    description:
      "The maximum number of items to return; under --export, the total to write, 10000 by default",
  });
  expect(schema.input.properties.cursor).toMatchObject({
    type: "string",
    description: "Where to continue, taken from a previous call's next.cursor",
  });
});

test("--schema marks only List Commands", async () => {
  const mixed = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items,
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  });
  const root = JSON.parse((await mixed.run(["--schema"])).stdout);
  expect(root.commands.map((command: { list?: unknown }) => command.list)).toEqual([
    { limit: 5 },
    undefined,
  ]);
});

test("a List Command's examples may set limit and cursor, and help shows them", async () => {
  const many = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 50 },
    examples: [{ input: { limit: 10 } }, { input: { cursor: "abc" } }],
    run: () => [],
  });
  const help = (
    await createCli({ name: "x", version: "1.0.0", commands: { many } }).run(["many", "--help"])
  ).stdout;
  expect(help).toContain("  x many --limit 10\n  x many --cursor abc");
});

test("--max and its synonyms on a List Command hint --limit", async () => {
  expect((await cli.run(["items", "--max", "5"])).error?.hint).toBe(
    "Did you mean --tag or --limit?",
  );
  for (const flag of ["--per-page", "--page-size", "--count", "-n"]) {
    expect((await cli.run(["items", flag, "5"])).error?.hint).toMatch(/--limit\?/);
  }
});

test("ctx.page exists only on a List Command", () => {
  defineCommand({
    description: "x",
    input: z.object({}),
    output: z.array(z.number()),
    examples: [{ input: {} }],
    // @ts-expect-error a command without list has no ctx.page
    run: (_, ctx) => ctx.page([1], "c2"),
  });
});

test("a command without list may not set limit in an example", () => {
  defineCommand({
    description: "x",
    input: z.object({}),
    // @ts-expect-error limit is not an input of a command without list
    examples: [{ input: { limit: 10 } }],
    run: () => 1,
  });
});

test("a List Command's example type keeps the input's catchall", () => {
  const example = { q: "x", extra: 42 };
  defineCommand({
    description: "x",
    input: z.object({ q: z.string().describe("q") }).catchall(z.string()),
    output: z.array(z.number()),
    list: { limit: 5 },
    // @ts-expect-error the catchall takes strings only
    examples: [{ input: example }],
    run: () => [],
  });
});

test("ctx.page takes items of the output's type", () => {
  defineCommand({
    description: "x",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 5 },
    examples: [{ input: {} }],
    // @ts-expect-error the output holds numbers
    run: (_, ctx) => ctx.page(["a"], "c2"),
  });
});

test("ctx.commandLine may name a List Command", async () => {
  const failing = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items,
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "It is gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "Gone.", { hint: `Run: ${ctx.commandLine(items, { tag: "a" })}` });
        },
      }),
    },
  });
  expect((await failing.run(["get"])).error?.hint).toBe("Run: x items --tag a");
});

const pagedWith = (cursor: unknown, input: z.ZodObject = z.object({})) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input,
        output: z.array(z.number()),
        list: { limit: 2 },
        examples: [{ input: {} }],
        // As untyped JavaScript could pass it.
        run: (_input, ctx) => ctx.page([1], cursor as string),
      }),
    },
  });

test("a default computed per call stays out of next and never fails the call", async () => {
  let calls = 0;
  const asOf = z
    .string()
    .default(() => String(++calls))
    .describe("Snapshot time");
  const r = await pagedWith("c2", z.object({ asOf })).run(["items"]);
  expect(r.exitCode).toBe(0);
  expect(r.next).toEqual({ command: "x items --cursor c2", cursor: "c2" });
});

test.each([
  ["undefined", undefined],
  ["a number", 2],
  ["empty", ""],
])(
  "a cursor that is %s fails as OUTPUT_INVALID instead of a next that repeats the page",
  async (_, cursor) => {
    const r = await pagedWith(cursor).run(["items"]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.error?.code).toBe("OUTPUT_INVALID");
    expect(r.error?.message).toMatch(
      /^"x items" returned a cursor that is not a non-empty string: /,
    );
  },
);

test("a cursor holding a NUL character fails as OUTPUT_INVALID, since no shell argument carries it", async () => {
  const r = await pagedWith("a\u0000b").run(["items"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.error?.hint).toBe(BUG_HINT);
  expect(r.error?.message).toMatch(/NUL/);
});

test("an example holding a NUL character is a createCli issue", () => {
  const nul = defineCommand({
    description: "x",
    input: z.object({ q: z.string().describe("Query") }),
    examples: [{ input: { q: "a\u0000b" } }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { nul } })).toThrow(
    "nul: Example 1 does not survive its command line: --q holds a NUL character, which a shell argument cannot carry",
  );
});

test("ctx.commandLine of an input holding a NUL character fails the call as OUTPUT_INVALID", async () => {
  const failing = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items,
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "It is gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "Gone.", { details: ctx.commandLine(items, { tag: "a\u0000" }) });
        },
      }),
    },
  });
  const r = await failing.run(["get"]);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.error?.message).toMatch(/--tag holds a NUL character/);
});

test("a value --input gives as a string to a coercing field keeps the call valid and next runnable", async () => {
  const coerced = pagedWith(
    "c2",
    z.object({ n: z.coerce.number().optional().describe("A number") }),
  );
  const r = await coerced.run(["items", "--input", '{"n":"5"}']);
  expect(r.exitCode).toBe(0);
  expect(r.next).toEqual({ command: "x items --n 5 --cursor c2", cursor: "c2" });
  expect((await coerced.run(r.next?.command.split(" ").slice(1) ?? [])).exitCode).toBe(0);
});

const LONE_SURROGATE = "a\ud800b";

test("a cursor holding a lone surrogate fails as OUTPUT_INVALID, since no shell argument carries it", async () => {
  const r = await pagedWith(LONE_SURROGATE).run(["items"]);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.error?.message).toMatch(
    /--cursor holds a lone surrogate, which a shell argument cannot carry/,
  );
});

test("an example holding a lone surrogate is a createCli issue", () => {
  const lone = defineCommand({
    description: "x",
    input: z.object({ q: z.string().describe("Query") }),
    examples: [{ input: { q: LONE_SURROGATE } }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { lone } })).toThrow(
    "lone: Example 1 does not survive its command line: --q holds a lone surrogate, which a shell argument cannot carry",
  );
});

test("ctx.commandLine of an input holding a lone surrogate fails the call as OUTPUT_INVALID", async () => {
  const failing = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items,
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "It is gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "Gone.", { details: ctx.commandLine(items, { tag: "\udc00" }) });
        },
      }),
    },
  });
  const r = await failing.run(["get"]);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.error?.message).toMatch(/--tag holds a lone surrogate/);
});

test("an example whose object field holds a NUL renders it JSON-escaped and is valid", () => {
  const escaped = defineCommand({
    description: "x",
    input: z.object({ body: z.object({ text: z.string() }).describe("Body") }),
    examples: [{ input: { body: { text: "a\u0000b" } } }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { escaped } })).not.toThrow();
});

test("next keeps every flag the caller gave, a value equal to a default included", async () => {
  let thisYear = 2026;
  const byYear = defineCommand({
    description: "List items of a year.",
    input: z.object({
      year: z
        .number()
        .int()
        .default(() => thisYear)
        .describe("Year"),
      order: z.enum(["asc", "desc"]).default("asc").describe("Order"),
    }),
    output: z.array(z.number()),
    list: { limit: 1 },
    examples: [{ input: { year: 2026, order: "asc" } }],
    run: (_input, ctx) => ctx.page([1], "c2"),
  });
  const years = createCli({ name: "x", version: "1.0.0", commands: { "by-year": byYear } });
  thisYear = 2027;

  const r = await years.run(["by-year", "--year", "2026", "--order", "asc", "--limit", "1"]);
  const help = (await years.run(["by-year", "--help"])).stdout;

  expect(r.error).toBeUndefined();
  expect(r.next?.command).toBe("x by-year --year 2026 --order asc --limit 1 --cursor c2");
  expect(help).toContain("  x by-year --year 2026 --order asc\n");
});
