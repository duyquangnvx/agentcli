import { expect, test } from "vitest";
import { z } from "zod";
import { type CommandTree, createCli, defineCommand } from "../src/index.ts";

const creatingCliWith = (commands: CommandTree) => () =>
  createCli({ name: "x", version: "1.0.0", commands });

const invalid = (...lines: string[]) =>
  new Error(["Invalid command definitions:", ...lines.map((line) => `  ${line}`)].join("\n"));

test("createCli lists every issue across nested commands at once", () => {
  const create = defineCommand({
    description: " ",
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
      "issue create: Command has no description.",
      'issue create: Input field "json" has no .describe().',
      'issue create: Input field "json" collides with the global --json flag.',
      'issue create: Array positional "tags" must be last.',
      'issue create: Positional "nope" is not an input field.',
      "issue create: Example 2 fails the input schema: tags: Invalid input: expected array, received string",
    ),
  );
});

test("an optional positional before a required one, and a repeated positional, fail createCli", () => {
  const tag = defineCommand({
    description: "Tag.",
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
    description: "Sync.",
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
    description: "Log in.",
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
  expect(creatingCliWith({ login })).toThrow(
    invalid(...["password", "clientSecret", "apiKey", "APIKey", "PASSWORD"].map(credential)),
  );
});

test("an example whose Command Line does not parse back to valid input fails createCli", () => {
  const at = defineCommand({
    description: "Schedule.",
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
    description: "Fail.",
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
    description: "Fail.",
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

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("a command needs at least one example, typed against its input", () => {
  const input = z.object({ id: z.number().describe("Id") });
  // @ts-expect-error examples is required
  defineCommand({ description: "x", input, run: () => 1 });
  // @ts-expect-error examples must not be empty
  defineCommand({ description: "x", input, examples: [], run: () => 1 });
  // @ts-expect-error an example's input must fit the input schema
  defineCommand({ description: "x", input, examples: [{ input: { id: "1" } }], run: () => 1 });
  defineCommand({
    description: "x",
    input,
    // @ts-expect-error a positional must be an input field
    positionals: ["nope"],
    examples: [{ input: { id: 1 } }],
    run: () => 1,
  });
});
