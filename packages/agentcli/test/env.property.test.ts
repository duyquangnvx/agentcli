import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const RUNS = 300;
const MIN_TOKEN_LENGTH = 40;

const deploy = defineCommand({
  description: "Deploy the app.",
  input: z.object({}),
  env: z
    .object({
      API_URL: z.url().describe("Base URL of the API"),
      API_TOKEN: z
        .string()
        .min(MIN_TOKEN_LENGTH, { error: (issue) => `too short: ${JSON.stringify(issue.input)}` })
        .describe("Token for the API"),
      RETRIES: z.coerce.number().int().describe("How often to retry"),
      REGION: z
        .string()
        .transform((region) => {
          if (region.includes("-")) throw new Error(`no region ${region}`);
          return region;
        })
        .optional()
        .describe("Region to deploy to"),
    })
    .refine((env) => !env.API_URL.includes(env.API_TOKEN), {
      error: (issue) => `token inside the URL: ${JSON.stringify(issue.input)}`,
    }),
  examples: [{ input: {} }],
  run: () => null,
});

const cli = createCli({ name: "x", version: "1.0.0", commands: { deploy } });

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** A value holding a uuid, which appears in no output the kernel writes by itself. */
const secret = (prefix: string) =>
  fc
    .tuple(fc.uuid(), fc.string({ unit: "grapheme" }), fc.constantFrom("", "x", "/a"))
    .map(([id, rest, suffix]) => `${prefix}${id}${suffix}${rest}`);

const env = fc.record(
  {
    API_URL: fc.oneof(secret("https://"), secret(""), fc.constant("https://api.example.com")),
    API_TOKEN: fc.oneof(secret(""), secret("tok-")),
    RETRIES: fc.oneof(fc.nat().map(String), secret("")),
    REGION: fc.oneof(fc.constantFrom("eu", "us"), secret(""), secret("eu-")),
  },
  { requiredKeys: [] },
);

test("no value of a declared variable reaches stdout or stderr, whether the variables pass or fail", async () => {
  await fc.assert(
    fc.asyncProperty(env, fc.boolean(), async (given, isTTY) => {
      const r = await cli.run(["deploy"], { env: given, isTTY });
      const output = r.stdout + r.stderr + JSON.stringify(r.error ?? null);
      for (const value of Object.values(given)) {
        if (UUID.test(value)) expect(output).not.toContain(value);
      }
    }),
    { numRuns: RUNS },
  );
});
