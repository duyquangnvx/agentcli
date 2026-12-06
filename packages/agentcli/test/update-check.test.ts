import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { defineCommand } from "../src/index.ts";
import { updateCacheOf } from "../src/internal/update-check.ts";
import type { CliInfo } from "../src/package.ts";
import { latestForVersion } from "../src/update-check.ts";

const check = defineCommand({
  description: "Find the latest version.",
  input: z.object({}),
  run: () => ({ latest: null, global: false }),
});

test("--version whose Update Check cannot start records why before it answers", async () => {
  const home = await tempDir("agentcli-update-check-");
  const cli: CliInfo = {
    name: "tool",
    version: "1.0.0",
    packageName: "tool",
    packageDir: home,
    registry: null,
    docs: null,
    changelog: null,
  };
  const known = await latestForVersion(
    cli,
    { path: ["update"], check },
    {
      env: {},
      cache: updateCacheOf("tool", {}, home),
      now: () => Date.parse("2026-01-02T03:04:05.000Z"),
      relaunch: { command: join(home, "no-such-cli"), args: [] },
    },
  );
  expect(known).toEqual({ latest: null, upToDate: null });
  const cached: unknown = JSON.parse(
    await readFile(join(home, ".cache", "tool", "update-check.json"), "utf8"),
  );
  expect(cached).toEqual({
    checkedAt: "2026-01-02T03:04:05.000Z",
    latest: null,
    global: null,
    error: expect.stringContaining("Could not start the Update Check"),
  });
});
