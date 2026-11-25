import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const RUNS = 100;

const peek = defineCommand({
  description: "Show what an opened file would be sent as.",
  input: z.object({ path: z.string().describe("Path to the file") }),
  positionals: ["path"],
  examples: [{ input: { path: "cat.jpg" } }],
  async run(input, ctx) {
    const file = await ctx.openFile(input.path);
    return { type: file.type };
  },
});

const cli = createCli({ name: "x", version: "1.0.0", commands: { peek } });

const TYPES = [
  ["png", "image/png"],
  ["jpeg", "image/jpeg"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
  ["json", "application/json"],
  ["webm", "video/webm"],
  ["gz", "application/gzip"],
] as const;

const anyCase = (text: string): fc.Arbitrary<string> =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) => Array.from(text, (char, i) => (upper[i] ? char.toUpperCase() : char)).join(""));

test("an opened file's type comes from its extension in any letter case", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agentcli-upload-property-"));
  await fc.assert(
    fc.asyncProperty(
      fc
        .constantFrom(...TYPES)
        .chain(([extension, type]) => anyCase(extension).map((spelled) => ({ spelled, type }))),
      async ({ spelled, type }) => {
        const path = join(folder, `file.${spelled}`);
        await writeFile(path, "x");
        const r = await cli.run(["peek", path]);
        expect(r.data).toEqual({ type });
      },
    ),
    { numRuns: RUNS },
  );
});
