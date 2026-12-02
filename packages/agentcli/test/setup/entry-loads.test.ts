import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "vitest";

import { tempDir } from "../../../../scripts/temp-dir.ts";

const packageDir = fileURLToPath(new URL("../..", import.meta.url));
const recordLoads = new URL("../fixtures/record-loads.ts", import.meta.url).href;

const loadedByImporting = async (specifier: string): Promise<readonly string[]> => {
  const record = join(await tempDir("agentcli-loads-"), "loaded.json");
  await promisify(execFile)(
    process.execPath,
    [
      "--conditions=source",
      "--import",
      recordLoads,
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(specifier)});`,
    ],
    { cwd: packageDir, env: { ...process.env, RECORD_LOADS_TO: record } },
  );
  const loaded: unknown = JSON.parse(await readFile(record, "utf8"));
  if (!Array.isArray(loaded) || !loaded.every((url) => typeof url === "string")) {
    throw new Error(`Expected ${record} to hold an array of module URLs`);
  }
  return loaded;
};

test("importing the setup entry loads no yaml module", async () => {
  const loaded = await loadedByImporting("@duyquangnvx/agentcli/setup");

  expect(loaded.some((url) => url.endsWith("/src/setup/index.ts"))).toBe(true);
  expect(loaded.filter((url) => url.includes("/node_modules/yaml/"))).toEqual([]);
});
