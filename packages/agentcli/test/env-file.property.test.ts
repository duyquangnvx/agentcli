import { writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { ConfigDirEnv, configDir, createCli, defineCommand } from "../src/index.ts";

const RUNS = 300;
const HOME = "/home/op";

test("configDir treats any XDG_CONFIG_HOME that is not absolute as unset", () => {
  const unset = configDir({ name: "x" }, { HOME });
  fc.assert(
    fc.property(
      fc.string().filter((value) => !isAbsolute(value)),
      (value) => {
        expect(configDir({ name: "x" }, { HOME, XDG_CONFIG_HOME: value })).toBe(unset);
      },
    ),
    { numRuns: RUNS },
  );
});

const relativePath = fc
  .array(fc.stringMatching(/^[\w.-]{1,8}$/), { minLength: 1, maxLength: 4 })
  .map((segments) => segments.join("/"));

test("configDir reads any relative HOME as the folder it names from the working folder", () => {
  fc.assert(
    fc.property(relativePath, (home) => {
      expect(configDir({ name: "x" }, { HOME: home })).toBe(
        configDir({ name: "x" }, { HOME: join(process.cwd(), home) }),
      );
    }),
    { numRuns: RUNS },
  );
});

test("configDir throws exactly when env has neither a HOME nor an absolute XDG_CONFIG_HOME", () => {
  fc.assert(
    fc.property(
      fc.option(fc.constantFrom("", "op", HOME), { nil: undefined }),
      fc.option(fc.constantFrom("", "conf", "/xdg"), { nil: undefined }),
      (home, xdg) => {
        const env = { HOME: home, XDG_CONFIG_HOME: xdg };
        const found = () => configDir({ name: "x" }, env);
        if (!home && !(xdg !== undefined && isAbsolute(xdg))) expect(found).toThrow();
        else expect(found).not.toThrow();
      },
    ),
    { numRuns: RUNS },
  );
});

const FILE_RUNS = 50;
const fileValue = fc.stringMatching(/^[\w/.-]{1,12}$/);

const where = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    where: defineCommand({
      description: "Show the config folder.",
      input: z.object({}),
      env: ConfigDirEnv,
      examples: [{ input: {} }],
      run: (_input, ctx) => configDir(ctx.cli, ctx.env),
    }),
  },
});

test("whatever the env file holds, it never moves the config folder from the one HOME names", async () => {
  const dir = await tempDir("agentcli-env-property-");
  const home = join(dir, "home");
  await fc.assert(
    fc.asyncProperty(
      fc.dictionary(fc.constantFrom("HOME", "XDG_CONFIG_HOME", "TOKEN", "REGION"), fileValue),
      async (variables) => {
        const envFile = join(dir, "env");
        await writeFile(
          envFile,
          Object.entries(variables)
            .map(([name, value]) => `${name}=${value}\n`)
            .join(""),
        );
        const r = await where.run(["where"], { env: { HOME: home }, envFile });
        expect(r.data).toBe(join(home, ".config", "x"));
      },
    ),
    { numRuns: FILE_RUNS },
  );
});
