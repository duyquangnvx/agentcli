import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { build } from "tsdown";
import { expect, test } from "vitest";

import { tempDir } from "../scripts/temp-dir.ts";

const SOURCE_CONDITIONS = ["source", "import", "node", "default"];
const recordLoads = new URL("../scripts/record-loads.ts", import.meta.url).href;

const EXAMPLES = [
  { folder: "todo", bin: "todo" },
  { folder: "github", bin: "gh-agent" },
] as const;

const bundle = async (exampleDir: string): Promise<void> => {
  await build({
    cwd: exampleDir,
    logLevel: "silent",
    inputOptions: { resolve: { conditionNames: SOURCE_CONDITIONS } },
  });
};

const loadedByRunning = async (
  bin: string,
  argv: readonly string[],
): Promise<{
  readonly stdout: string;
  readonly loaded: readonly string[];
}> => {
  const record = join(await tempDir("agentcli-bundle-loads-"), "loaded.json");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", recordLoads, bin, ...argv],
    { env: { ...process.env, RECORD_LOADS_TO: record } },
  );
  const loaded: unknown = JSON.parse(await readFile(record, "utf8"));
  if (!Array.isArray(loaded) || !loaded.every((url) => typeof url === "string")) {
    throw new Error(`Expected ${record} to hold an array of module URLs`);
  }
  return { stdout, loaded };
};

test.each(EXAMPLES)(
  "the bundled $bin bin loads only its own dist files for --version",
  async ({ folder, bin }) => {
    const exampleDir = fileURLToPath(new URL(`./${folder}/`, import.meta.url));
    await bundle(exampleDir);
    const dist = pathToFileURL(join(exampleDir, "dist")).href;

    const { stdout, loaded } = await loadedByRunning(join(exampleDir, "dist", `${bin}.mjs`), [
      "--version",
    ]);

    expect(JSON.parse(stdout)).toMatchObject({ docs: join(exampleDir, "docs") });
    const files = loaded.filter((url) => url.startsWith("file:") && url !== recordLoads);
    expect(files.filter((url) => !url.startsWith(`${dist}/`))).toEqual([]);
  },
);
