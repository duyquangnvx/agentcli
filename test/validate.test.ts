import { expect, test } from "vitest";
import { z } from "zod";
import { type CommandTree, createCli, defineCommand } from "../src/index.js";

const creatingCliWith = (commands: CommandTree) => () =>
  createCli({ name: "x", version: "1.0.0", commands });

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
    new Error(
      [
        "Invalid command definitions:",
        '  tag: Optional positional "label" comes before required "id", so "id" cannot be passed positionally alone.',
        '  tag: Positional "id" is listed more than once.',
      ].join("\n"),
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
    'sync: Input field "noCache" is spelled --no-cache, which negates "cache".',
  );
});

test("createCli lists every issue across nested commands at once", () => {
  const create = defineCommand({
    description: " ",
    input: z.object({
      tags: z.array(z.string()).describe("Tags"),
      json: z.string().optional(),
    }),
    positionals: ["tags", "nope" as "tags"],
    examples: [
      { input: { tags: [] } },
      { input: { tags: "a" as unknown as string[] } },
    ],
    run: () => null,
  });
  expect(creatingCliWith({ issue: { create } })).toThrow(
    new Error(
      [
        "Invalid command definitions:",
        "  issue create: Command has no description.",
        '  issue create: Input field "json" has no .describe().',
        '  issue create: Input field "json" collides with the global --json flag.',
        '  issue create: Array positional "tags" must be last.',
        '  issue create: Positional "nope" is not an input field.',
        "  issue create: Example 2 fails the input schema: tags: Invalid input: expected array, received string",
      ].join("\n"),
    ),
  );
});

test("env fields need a description, an UPPER_SNAKE name and a type a string can satisfy", () => {
  const serve = defineCommand({
    description: "Serve.",
    input: z.object({}),
    env: z.object({
      PORT: z.number().describe("Port"),
      apiHost: z.string().describe("Host"),
      LOG_LEVEL: z.enum(["info", "debug"]).optional(),
      WORKERS: z.coerce.number().default(1).describe("Worker count"),
      VERBOSE: z.stringbool().default(false).describe("Log more"),
      FLAG: z.union([z.number(), z.boolean()]).describe("Never a string"),
      HOME_URL: z
        .string()
        .transform((s) => new URL(s))
        .describe("Parsed URL"),
      CONFIG: z
        .string()
        .transform((s) => JSON.parse(s))
        .pipe(z.object({ a: z.number() }))
        .describe("JSON config"),
    }),
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(creatingCliWith({ serve })).toThrow(
    new Error(
      [
        "Invalid command definitions:",
        '  serve: Env variable "PORT" rejects every string; use z.coerce or z.stringbool.',
        '  serve: Env variable "apiHost" is not UPPER_SNAKE_CASE.',
        '  serve: Env variable "LOG_LEVEL" has no .describe().',
        '  serve: Env variable "FLAG" rejects every string; use z.coerce or z.stringbool.',
      ].join("\n"),
    ),
  );
});

test("one env variable described differently by two commands fails createCli", () => {
  const command = (description: string) =>
    defineCommand({
      description: "Do it.",
      input: z.object({}),
      env: z.object({ TOKEN: z.string().describe(description) }),
      examples: [{ input: {} }],
      run: () => null,
    });
  expect(
    creatingCliWith({ a: command("API token"), b: { c: command("CI token") } }),
  ).toThrow(
    'b c: Env variable "TOKEN" is described differently in "a"; export one schema and reuse it.',
  );
});

test("input fields named like credentials fail createCli, cursors and token limits do not", () => {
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
  expect(creatingCliWith({ login })).toThrow(
    new Error(
      [
        "Invalid command definitions:",
        '  login: Input field "password" looks like a credential; read it from env so it stays out of shell history and agent context.',
        '  login: Input field "clientSecret" looks like a credential; read it from env so it stays out of shell history and agent context.',
        '  login: Input field "apiKey" looks like a credential; read it from env so it stays out of shell history and agent context.',
        '  login: Input field "APIKey" looks like a credential; read it from env so it stays out of shell history and agent context.',
        '  login: Input field "PASSWORD" looks like a credential; read it from env so it stays out of shell history and agent context.',
      ].join("\n"),
    ),
  );
});

test("an example whose command line does not parse back to valid input fails createCli", () => {
  const at = defineCommand({
    description: "Schedule.",
    input: z.object({ when: z.date().describe("When to run") }),
    examples: [{ input: { when: new Date(0) } }],
    run: () => null,
  });
  expect(creatingCliWith({ at })).toThrow(
    "at: Example 1 does not survive its command line: when: Invalid input: expected date, received string",
  );
});
