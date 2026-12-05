import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import { ConfigDirEnv, configDir, createCli, defineCommand } from "../../src/index.ts";
import { globalSetup } from "../../src/setup/index.ts";
import { machine } from "./machine.ts";

const RUNS = 30;
const CACHED_LATEST = "9.9.9";

const relativePath = fc
  .array(fc.stringMatching(/^[\w-]{1,8}$/), { minLength: 1, maxLength: 3 })
  .map((segments) => segments.join("/"));

test("for any relative HOME and working folder, the config folder and the Update Check cache start from the same home", async () => {
  const m = await machine();
  const cli = createCli({
    name: "tool",
    packageFrom: m.packageDir,
    commands: {
      ...globalSetup(),
      where: defineCommand({
        description: "Show the config folder.",
        input: z.object({}),
        env: ConfigDirEnv,
        examples: [{ input: {} }],
        run: (_input, ctx) => configDir(ctx.cli, ctx.env),
      }),
    },
  });
  await fc.assert(
    fc.asyncProperty(relativePath, relativePath, async (home, folder) => {
      const cwd = join(m.root, "cwd", folder);
      const cache = join(cwd, home, ".cache", "tool");
      await mkdir(cache, { recursive: true });
      await writeFile(
        join(cache, "update-check.json"),
        JSON.stringify({
          checkedAt: new Date().toISOString(),
          latest: CACHED_LATEST,
          global: true,
          error: null,
        }),
      );
      const at = { env: { HOME: home }, cwd };
      expect((await cli.run(["where"], at)).data).toBe(join(cwd, home, ".config", "tool"));
      expect((await cli.run(["--version"], at)).data).toMatchObject({ latest: CACHED_LATEST });
    }),
    { numRuns: RUNS },
  );
});
