import { expect, test } from "vitest";
import { z } from "zod";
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

test("--cursor reaches run, and is undefined without it", async () => {
  expect((await cli.run(["items", "--cursor", "abc"])).data).toEqual([{ limit: 5, cursor: "abc" }]);
  expect((await cli.run(["items"])).data).toEqual([{ limit: 5 }]);
});

test("help and --schema show limit and cursor with their descriptions and the default", async () => {
  const help = (await cli.run(["items", "--help"])).stdout;
  expect(help).toContain("--limit");
  expect(help).toContain("The maximum number of items to return");
  expect(help).toContain("5");
  expect(help).toContain("--cursor");
  expect(help).toContain("Where to continue, taken from a previous call's next.cursor");
  const schema = JSON.parse((await cli.run(["items", "--schema"])).stdout);
  expect(schema.input.properties.limit).toMatchObject({
    type: "integer",
    minimum: 1,
    default: 5,
    description: "The maximum number of items to return",
  });
  expect(schema.input.properties.cursor).toMatchObject({
    type: "string",
    description: "Where to continue, taken from a previous call's next.cursor",
  });
});

test("returning more items than limit fails as OUTPUT_INVALID", async () => {
  const many = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({}),
        output: z.array(z.number()),
        list: { limit: 2 },
        examples: [{ input: {} }],
        run: ({ limit }) => Array.from({ length: limit + 1 }, (_, i) => i),
      }),
    },
  });
  const r = await many.run(["items"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
});

test("only a read command with an array output may be a List Command", () => {
  const input = z.object({});
  const examples = [{ input: {} }] as [{ input: Record<string, never> }];
  const issues = (command: unknown) => {
    try {
      createCli({ name: "x", version: "1.0.0", commands: { bad: command as typeof items } });
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  };

  expect(
    issues(
      defineCommand({
        description: "x",
        input,
        output: z.array(z.number()),
        // @ts-expect-error a write command cannot be a List Command
        list: { limit: 5 },
        examples,
        effect: "write",
        plan: () => 1,
        apply: () => [],
      }),
    ),
  ).toContain('bad: A List Command must have effect "read".');
  expect(
    issues(
      defineCommand({
        description: "x",
        input,
        output: z.object({}),
        // @ts-expect-error a List Command's output must be an array
        list: { limit: 5 },
        examples,
        run: () => ({}),
      }),
    ),
  ).toContain("bad: A List Command's output must be a z.array().");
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
    /a: Input field "limit" is added by list; remove it from input\.[\s\S]*b: Input field "cursor" is added by list; remove it from input\./,
  );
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

test("ctx.page ends stderr with next, carrying the cursor and the call that continues", async () => {
  const r = await paged.run(["items"]);
  expect(r.data).toEqual([
    { id: 1, name: "a" },
    { id: 2, name: "b" },
  ]);
  expect(r.stderr).toBe('fetching\n{"next":{"cursor":"c2","command":"x items --cursor c2"}}');
  expect(r.next).toEqual({ cursor: "c2", command: "x items --cursor c2" });
});

test("returning a plain array prints no next", async () => {
  const r = await paged.run(["items", "--cursor", "c2"]);
  expect(r.data).toEqual([{ id: 3, name: "c" }]);
  expect(r.next).toBeUndefined();
  expect(r.stderr).toBe("fetching");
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
  expect(r.next).toEqual({ cursor: "c2", command: "x items --q 2 --cursor c2" });
});

test("the limit is the one the call asked for, even if run changes input.limit", async () => {
  const sneaky = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({}),
        output: z.array(z.number()),
        list: { limit: 5 },
        examples: [{ input: {} }],
        run: (input) => {
          input.limit = 10000;
          return [1, 2, 3, 4];
        },
      }),
    },
  });
  const r = await sneaky.run(["items", "--limit", "1"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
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
    ).toThrow(`bad: list.limit must be an integer of at least 1, got ${limit}.`);
  }
});

test("next keeps the call's --fields and an explicit --json, so the next page reads the same", async () => {
  const r = await paged.run(["items", "--fields", "id", "--json"], { isTTY: true });
  expect(r.data).toEqual([{ id: 1 }, { id: 2 }]);
  expect(r.next?.command).toBe("x items --cursor c2 --fields id --json");
  expect((await paged.run(["items", "--fields", "id,name"])).next?.command).toBe(
    "x items --cursor c2 --fields id,name",
  );
});

test("a List Command's examples may set limit and cursor, and help shows them", async () => {
  const paged = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 50 },
    examples: [{ input: { limit: 10 } }, { input: { cursor: "abc" } }],
    run: () => [],
  });
  const help = (
    await createCli({ name: "x", version: "1.0.0", commands: { paged } }).run(["paged", "--help"])
  ).stdout;
  expect(help).toContain("x paged --limit 10");
  expect(help).toContain("x paged --cursor abc");
});

test("a command without list may not set limit in an example", () => {
  // @ts-expect-error limit is not an input of a command without list
  defineCommand({
    description: "x",
    input: z.object({}),
    examples: [{ input: { limit: 10 } }],
    run: () => 1,
  });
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
    "Example 1 fails the input schema",
  );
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
