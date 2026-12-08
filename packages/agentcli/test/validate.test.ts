import { expect, test } from "vitest";
import { z } from "zod";

import { type CommandTree, ConfigDirEnv, createCli, defineCommand } from "../src/index.ts";

const creatingCliWith = (commands: CommandTree) => () =>
  createCli({ name: "x", version: "1.0.0", commands });

const invalid = (...lines: string[]) =>
  new Error(["Invalid command definitions:", ...lines.map((line) => `  ${line}`)].join("\n"));

test("createCli lists every issue across nested commands at once", () => {
  const create = defineCommand({
    summary: " ",
    input: z.object({
      tags: z.array(z.string()).describe("Tags"),
      json: z.string().optional(),
    }),
    positionals: ["tags", "nope" as "tags"],
    examples: [{ input: { tags: [] } }, { input: { tags: "a" as unknown as string[] } }],
    run: () => null,
  });
  expect(creatingCliWith({ issue: { create } })).toThrow(
    invalid(
      "issue create: Command has no summary.",
      'issue create: Input field "json" has no .describe().',
      'issue create: Input field "json" collides with the global --json flag.',
      'issue create: Array positional "tags" must be last.',
      'issue create: Positional "nope" is not an input field.',
      "issue create: Example 2 fails the input schema: tags: Invalid input: expected array, received string",
    ),
  );
});

test("a Summary over 80 characters or on more than one line fails createCli", () => {
  const command = (summary: string) =>
    defineCommand({ summary, input: z.object({}), run: () => null });
  expect(creatingCliWith({ fits: command("x".repeat(80)) })).not.toThrow();
  expect(
    creatingCliWith({
      long: command("x".repeat(81)),
      split: command("Sync todos.\nThen report."),
    }),
  ).toThrow(
    invalid(
      "long: Summary is 81 characters; keep it to one line of at most 80, and put the rest in description.",
      "split: Summary spans more than one line; keep it to one line of at most 80, and put the rest in description.",
    ),
  );
});

test("a CLI description over 80 characters or on more than one line fails createCli", () => {
  const ping = defineCommand({ summary: "Ping.", input: z.object({}), run: () => null });
  expect(() =>
    createCli({ name: "x", version: "1.0.0", description: "y".repeat(81), commands: { ping } }),
  ).toThrow(invalid("The CLI's description is 81 characters; keep it to one line of at most 80."));
});

test("an optional positional before a required one, and a repeated positional, fail createCli", () => {
  const tag = defineCommand({
    summary: "Tag.",
    input: z.object({
      label: z.string().optional().describe("Label"),
      id: z.string().describe("Id"),
    }),
    positionals: ["label", "id", "id"],
    examples: [{ input: { id: "a" } }],
    run: () => null,
  });
  expect(creatingCliWith({ tag })).toThrow(
    invalid(
      'tag: Optional positional "label" comes before required "id", so "id" cannot be passed positionally alone.',
      'tag: Positional "id" is listed more than once.',
    ),
  );
});

test("a field whose flag is another boolean's negation fails createCli", () => {
  const sync = defineCommand({
    summary: "Sync.",
    input: z.object({
      cache: z.boolean().default(true).describe("Use the cache"),
      noCache: z.string().optional().describe("Something else"),
    }),
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(creatingCliWith({ sync })).toThrow(
    invalid('sync: Input field "noCache" is spelled --no-cache, which negates "cache".'),
  );
});

test("input fields named like credentials fail createCli; cursors and token limits do not", () => {
  const login = defineCommand({
    summary: "Log in.",
    input: z.object({
      password: z.string().describe("Password"),
      clientSecret: z.string().describe("Secret"),
      apiKey: z.string().describe("Key"),
      APIKey: z.string().optional().describe("Shouted key"),
      PASSWORD: z.string().optional().describe("Shouted password"),
      pageToken: z.string().optional().describe("Cursor"),
      maxTokens: z.number().optional().describe("Limit"),
    }),
    examples: [{ input: { password: "p", clientSecret: "s", apiKey: "k" } }],
    run: () => null,
  });
  const credential = (key: string) =>
    `login: Input field "${key}" looks like a credential; read it from env so it stays out of shell history and agent context.`;
  const shouted = (key: string) =>
    `login: Input field "${key}" is not camelCase, so its flag cannot be --kebab-case of it.`;
  expect(creatingCliWith({ login })).toThrow(
    invalid(
      ...["password", "clientSecret", "apiKey"].map(credential),
      shouted("APIKey"),
      credential("APIKey"),
      shouted("PASSWORD"),
      credential("PASSWORD"),
    ),
  );
});

test("an example whose Command Line does not parse back to valid input fails createCli", () => {
  const at = defineCommand({
    summary: "Schedule.",
    input: z.object({ when: z.date().describe("When to run") }),
    examples: [{ input: { when: new Date(0) } }],
    run: () => null,
  });
  expect(creatingCliWith({ at })).toThrow(
    invalid(
      "at: Example 1 does not survive its command line: when: Invalid input: expected date, received string",
    ),
  );
});

test("an error code that is not UPPER_SNAKE, or has no description, fails createCli", () => {
  const sloppy = defineCommand({
    summary: "Fail.",
    input: z.object({}),
    errors: {
      notFound: { exit: "notFound", description: "Missing." },
      GONE: { exit: "notFound", description: " " },
    },
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(creatingCliWith({ sloppy })).toThrow(
    invalid(
      'sloppy: Error code "notFound" is not UPPER_SNAKE_CASE.',
      'sloppy: Error code "GONE" has no description.',
    ),
  );
});

test("a command that declares a framework code fails createCli", () => {
  const clash = defineCommand({
    summary: "Fail.",
    input: z.object({}),
    errors: {
      INTERNAL: { exit: "failure", description: "Crashed." },
      UNKNOWN_FLAG: { exit: "usage", description: "Bad flag." },
    },
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(creatingCliWith({ clash })).toThrow(
    invalid(
      'clash: Error code "INTERNAL" is one the framework already uses.',
      'clash: Error code "UNKNOWN_FLAG" is one the framework already uses.',
    ),
  );
});

test("a command without examples passes createCli", () => {
  const ping = defineCommand({ summary: "Ping.", input: z.object({}), run: () => null });
  const none = defineCommand({
    summary: "None.",
    input: z.object({}),
    examples: [],
    run: () => null,
  });
  expect(creatingCliWith({ ping, none })).not.toThrow();
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("examples are optional, and each one given is typed against the input", () => {
  const input = z.object({ id: z.number().describe("Id") });
  defineCommand({ summary: "x", input, run: () => 1 });
  defineCommand({ summary: "x", input, examples: [], run: () => 1 });
  // @ts-expect-error an example's input must fit the input schema
  defineCommand({ summary: "x", input, examples: [{ input: { id: "1" } }], run: () => 1 });
  defineCommand({
    summary: "x",
    input,
    // @ts-expect-error a positional must be an input field
    positionals: ["nope"],
    examples: [{ input: { id: 1 } }],
    run: () => 1,
  });
});

test("a command or group name that is not a lowercase kebab-case word fails createCli", () => {
  const command = defineCommand({
    summary: "Go.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(creatingCliWith({ "a b": command, a: { b: command }, "-x": { Go: command } })).toThrow(
    invalid(
      'a b: Name "a b" is not a lowercase kebab-case word.',
      '-x: Name "-x" is not a lowercase kebab-case word.',
      '-x Go: Name "Go" is not a lowercase kebab-case word.',
    ),
  );
});

test("an input field that is not camelCase fails createCli, so no two fields share a flag", () => {
  const go = defineCommand({
    summary: "Go.",
    input: z.object({
      fooBar: z.string().optional().describe("One"),
      "foo-bar": z.string().optional().describe("Two"),
      foo_baz: z.string().optional().describe("Three"),
    }),
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(creatingCliWith({ go })).toThrow(
    invalid(
      'go: Input field "foo-bar" is not camelCase, so its flag cannot be --kebab-case of it.',
      'go: Input field "foo_baz" is not camelCase, so its flag cannot be --kebab-case of it.',
    ),
  );
});

test.each([
  ["a Date", new Date(0)],
  ["NaN", Number.NaN],
])(
  "an example holding %s in an unknown field fails createCli, since it comes back changed",
  (_, meta) => {
    const go = defineCommand({
      summary: "Go.",
      input: z.object({ meta: z.unknown().optional().describe("Anything") }),
      examples: [{ input: { meta } }],
      run: () => null,
    });
    expect(creatingCliWith({ go })).toThrow(/go: Example 1 does not survive its command line/);
  },
);

test.each([true, false])(
  "an example holding %s in an unknown field survives its Command Line",
  (meta) => {
    const go = defineCommand({
      summary: "Go.",
      input: z.object({ meta: z.unknown().optional().describe("Anything") }),
      examples: [{ input: { meta } }],
      run: () => null,
    });
    expect(creatingCliWith({ go })).not.toThrow();
  },
);

test("a command tree accepts only commands whose input is a Zod object", () => {
  const notACommand = {
    kind: "command",
    description: "Go.",
    input: "not a schema",
    examples: [{ input: {} }],
    run: () => null,
  } as const;
  // @ts-expect-error input must be a z.object()
  expect(creatingCliWith({ notACommand })).toThrow();
});

const withEnv = (env: z.ZodObject) =>
  defineCommand({
    summary: "Read env.",
    input: z.object({}),
    env,
    examples: [{ input: {} }],
    run: () => null,
  });

test("an env variable that rejects every string fails createCli; coerced, stringbool and string pipes pass", () => {
  expect(
    creatingCliWith({
      go: withEnv(
        z.object({
          PORT: z.number().describe("Port"),
          FLAG: z.union([z.number(), z.boolean()]).describe("Flag"),
        }),
      ),
    }),
  ).toThrow(
    invalid(
      'go: Env variable "PORT" rejects every string; use z.coerce or z.stringbool.',
      'go: Env variable "FLAG" rejects every string; use z.coerce or z.stringbool.',
    ),
  );
  expect(
    creatingCliWith({
      go: withEnv(
        z.object({
          PORT: z.coerce.number().default(80).describe("Port"),
          DEBUG: z.stringbool().optional().describe("Debug"),
          SIZE: z
            .string()
            .transform((s) => s.length)
            .describe("Size"),
          COUNT: z.string().pipe(z.coerce.number()).describe("Count"),
          MODE: z.enum(["a", "b"]).describe("Mode"),
        }),
      ),
    }),
  ).not.toThrow();
});

test("an env variable not UPPER_SNAKE_CASE or without .describe() fails createCli", () => {
  expect(
    creatingCliWith({
      go: withEnv(z.object({ apiHost: z.string().describe("Host"), TOKEN: z.string() })),
    }),
  ).toThrow(
    invalid(
      'go: Env variable "apiHost" is not UPPER_SNAKE_CASE.',
      'go: Env variable "TOKEN" has no .describe().',
    ),
  );
});

test.each([
  ["described", z.string().describe("Token")],
  ["checked", z.string().min(10).describe("API token")],
])("one env variable %s differently by two commands fails createCli", (_how, other) => {
  expect(
    creatingCliWith({
      a: withEnv(z.object({ TOKEN: z.string().describe("API token") })),
      b: withEnv(z.object({ TOKEN: other })),
    }),
  ).toThrow(
    invalid(
      'b: Env variable "TOKEN" is declared with a different schema in "a"; export one schema and reuse it.',
    ),
  );
});

test("ConfigDirEnv, extended or not, serves any number of commands and resources that find the config folder", () => {
  expect(
    creatingCliWith({
      a: withEnv(ConfigDirEnv),
      b: withEnv(ConfigDirEnv.extend({ TOKEN: z.string().describe("API token") })),
    }),
  ).not.toThrow();
});

test("an env variable whose union has a branch that takes strings passes createCli", () => {
  expect(
    creatingCliWith({
      go: withEnv(
        z.object({
          VALUE: z.union([z.coerce.number(), z.coerce.boolean()]).describe("Value"),
          MAYBE: z.union([z.number(), z.coerce.number()]).optional().describe("Maybe"),
        }),
      ),
    }),
  ).not.toThrow();
});

test.each([
  ["z.looseObject", z.looseObject({ id: z.string().describe("Id") })],
  ["passthrough", z.object({ id: z.string().describe("Id") }).passthrough()],
  ["catchall", z.object({ id: z.string().describe("Id") }).catchall(z.string())],
])("an input that accepts unknown keys, by %s, fails createCli", (_, input) => {
  const show = defineCommand({
    summary: "Show.",
    input,
    examples: [{ input: { id: "a" } }],
    run: () => null,
  });
  expect(creatingCliWith({ show })).toThrow(
    invalid(
      "show: Input accepts keys it does not declare, which have no flag; use z.object() or z.strictObject().",
    ),
  );
});

test("a strict input object passes createCli", () => {
  const show = defineCommand({
    summary: "Show.",
    input: z.strictObject({ id: z.string().describe("Id") }),
    examples: [{ input: { id: "a" } }],
    run: () => null,
  });
  expect(creatingCliWith({ show })).not.toThrow();
});

test("a command that fails to compile still has its definition's other issues listed", () => {
  const show = defineCommand({
    summary: "",
    input: z.looseObject({ id: z.string() }),
    env: z.object({ apiHost: z.string().describe("Host") }),
    errors: { notFound: { exit: "notFound", description: "Missing." } },
    positionals: ["id", "nope"],
    run: () => null,
  });
  expect(creatingCliWith({ Show: show })).toThrow(
    invalid(
      "Show: Input accepts keys it does not declare, which have no flag; use z.object() or z.strictObject().",
      'Show: Name "Show" is not a lowercase kebab-case word.',
      "Show: Command has no summary.",
      'Show: Input field "id" has no .describe().',
      'Show: Env variable "apiHost" is not UPPER_SNAKE_CASE.',
      'Show: Error code "notFound" is not UPPER_SNAKE_CASE.',
      'Show: Positional "nope" is not an input field.',
    ),
  );
});

test("an env variable redeclared after a command that fails to compile is blamed on the later command", () => {
  const command = (input: z.ZodObject, env: z.ZodObject) =>
    defineCommand({ summary: "Go.", input, env, run: () => null });
  const commands = {
    first: command(z.looseObject({}), z.object({ HOST: z.string().describe("Host") })),
    second: command(z.object({}), z.object({ HOST: z.url().describe("Host") })),
  };
  expect(creatingCliWith(commands)).toThrow(
    invalid(
      "first: Input accepts keys it does not declare, which have no flag; use z.object() or z.strictObject().",
      'second: Env variable "HOST" is declared with a different schema in "first"; export one schema and reuse it.',
    ),
  );
});
