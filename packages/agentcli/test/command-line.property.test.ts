import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";
import { shellWords } from "../src/testkit/shell-words.ts";

const RUNS = 300;

const fields = z.object({
  title: z.string().optional().describe("Title"),
  count: z.number().default(1).describe("Count"),
  step: z.int().optional().describe("Step"),
  urgent: z.boolean().default(false).describe("Urgent"),
  notify: z.boolean().default(true).describe("Notify"),
  meta: z.unknown().optional().describe("Anything"),
  tags: z.array(z.string()).optional().describe("Tags"),
  labels: z.record(z.string(), z.string()).optional().describe("Labels"),
  limits: z.record(z.string(), z.int()).optional().describe("Limits"),
  due: z
    .union([z.iso.date(), z.literal("none")])
    .optional()
    .describe("Due"),
});

const save = defineCommand({
  description: "Save.",
  input: fields,
  output: z.record(z.string(), z.unknown()),
  positionals: ["title", "tags"],
  effect: "write",
  examples: [{ input: { title: "a" } }],
  plan: (input) => input,
  apply: (changes) => changes,
});

const cli = createCli({ name: "x", version: "1.0.0", commands: { save } });

const text = fc.oneof(fc.string(), fc.string({ unit: "grapheme" }), fc.string({ unit: "binary" }));

const isoDate = fc
  .date({ min: new Date("1000-01-01"), max: new Date("9999-12-31"), noInvalidDate: true })
  .map((date) => date.toISOString().slice(0, "YYYY-MM-DD".length));

const input = fc.record(
  {
    title: text,
    count: fc.double({ noNaN: true, noDefaultInfinity: true }),
    step: fc.maxSafeInteger(),
    urgent: fc.boolean(),
    notify: fc.boolean(),
    meta: fc.jsonValue(),
    tags: fc.array(text),
    labels: fc.dictionary(text, text),
    limits: fc.dictionary(text, fc.maxSafeInteger()),
    due: fc.oneof(isoDate, fc.constant("none")),
  },
  { requiredKeys: [] },
);

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Whether some string in `value` holds what no shell argument carries byte for byte. */
const holdsUncarriable = (value: unknown): boolean => {
  if (typeof value === "string") return value.includes("\u0000") || LONE_SURROGATE.test(value);
  if (Array.isArray(value)) return value.some(holdsUncarriable);
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(
      ([key, item]) => holdsUncarriable(key) || holdsUncarriable(item),
    );
  }
  return false;
};

test("a dry run's command, split as a shell does, runs to the input the dry run was given", async () => {
  await fc.assert(
    fc.asyncProperty(input, async (given) => {
      const sent = JSON.stringify(given);
      const dry = await cli.run(["save", "--input", sent, "--dry-run"]);
      if (dry.dryRun === undefined) {
        expect(dry.error?.code).toBe("INVALID_INPUT");
        expect(holdsUncarriable(given)).toBe(true);
        return;
      }
      const [name, ...argv] = shellWords(dry.dryRun.command) ?? [];
      expect(name).toBe("x");
      const ran = await cli.run(argv);
      expect(ran.error).toBeUndefined();
      expect(ran.data).toEqual(fields.parse(JSON.parse(sent)));
    }),
    { numRuns: RUNS },
  );
});
