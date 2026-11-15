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
