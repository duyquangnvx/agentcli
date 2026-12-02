import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "tsdown";
import { expect, test } from "vitest";

import { modulesLoadedBy } from "../scripts/modules-loaded.ts";

const SOURCE_CONDITIONS = ["source", "import", "node", "default"];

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

test.each(EXAMPLES)(
  "the bundled $bin bin loads only its own dist files for --version",
  async ({ folder, bin }) => {
    const exampleDir = fileURLToPath(new URL(`./${folder}/`, import.meta.url));
    await bundle(exampleDir);
    const dist = pathToFileURL(join(exampleDir, "dist")).href;

    const { stdout, loaded } = await modulesLoadedBy([
      join(exampleDir, "dist", `${bin}.mjs`),
      "--version",
    ]);

    expect(JSON.parse(stdout)).toMatchObject({ docs: join(exampleDir, "docs") });
    const files = loaded.filter((url) => url.startsWith("file:"));
    expect(files.filter((url) => !url.startsWith(`${dist}/`))).toEqual([]);
  },
);
