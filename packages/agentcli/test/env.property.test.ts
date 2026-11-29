import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, onTestFinished, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../src/index.ts";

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

const NAMES = ["A", "B"] as const;
const VALUE = fc.constantFrom("", "x", "y");
const ORIGIN_RUNS = 100;

const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

const expectedOrigin = (
  fromProcess: string | undefined,
  fromFile: string | undefined,
  envFile: string,
) => {
  if (isSet(fromProcess)) {
    return {
      origin: { from: "environment", matchesFile: fromFile === fromProcess },
      value: fromProcess,
    };
  }
  if (isSet(fromFile)) return { origin: { from: "env-file", path: envFile }, value: fromFile };
  return { origin: null, value: null };
};

const originCli = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    origins: defineCommand({
      description: "Say where each variable comes from and what it holds.",
      input: z.object({}),
      uses: {
        origins: defineResource({
          env: z.object({
            A: z.string().optional().describe("A"),
            B: z.string().optional().describe("B"),
          }),
          create: (ctx) =>
            Object.fromEntries(
              NAMES.map((name) => [
                name,
                { origin: ctx.envFrom(name) ?? null, value: ctx.env[name] ?? null },
              ]),
            ),
        }),
      },
      examples: [{ input: {} }],
      run: (_input, ctx) => ctx.origins,
    }),
  },
});

test("envFrom names the environment when it holds a non-empty value, else the env file when that does, and the value read is that source's", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-origin-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const envFile = join(dir, "env");
  const layer = fc.record({ A: VALUE, B: VALUE }, { requiredKeys: [] });
  await fc.assert(
    fc.asyncProperty(layer, fc.option(layer, { nil: undefined }), async (processEnv, file) => {
      if (file !== undefined) {
        await writeFile(
          envFile,
          Object.entries(file)
            .map(([k, v]) => `${k}=${v}\n`)
            .join(""),
        );
      }
      const r = await originCli.run(["origins"], {
        env: processEnv,
        ...(file === undefined ? {} : { envFile }),
      });
      for (const name of NAMES) {
        expect(r.data).toMatchObject({
          [name]: expectedOrigin(processEnv[name], file?.[name], envFile),
        });
      }
    }),
    { numRuns: ORIGIN_RUNS },
  );
});
