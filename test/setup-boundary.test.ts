import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

const repo = join(import.meta.dirname, "..");

const FILES: Record<string, string> = {
  "src/cli-imports-setup.ts": 'import { globalSetup } from "./setup/index.ts";',
  "src/cli-imports-setup-file.ts": 'import { globalSetup } from "./setup/global.ts";',
  "src/cli-imports-setup-by-long-path.ts": 'import { globalSetup } from "../src/setup/index.ts";',
  "src/nested/imports-setup.ts": 'import { globalSetup } from "../setup/global.ts";',
  "src/cli-imports-setup-entry.ts": 'import { globalSetup } from "@duyquangnvx/agentcli/setup";',
  "src/cli-imports-own-module.ts": 'import { invoke } from "./invoke.ts";',
  "src/setup/public-entry.ts": 'import { createCli } from "../index.ts";',
  "src/setup/own-file.ts": 'import { npmBesideNode } from "./npm.ts";',
  "src/setup/home.ts": 'import { configDirOf } from "../home.ts";',
  "src/setup/zod.ts": 'import { z } from "zod";',
  "src/setup/builtin.ts": 'import { join } from "node:path";',
  "src/setup/builtin-subpath.ts": 'import { cp } from "node:fs/promises";',
  "src/setup/core-module.ts": 'import { invoke } from "../invoke.ts";',
  "src/setup/core-by-long-path.ts": 'import { invoke } from "../../src/invoke.ts";',
  "src/setup/example.ts": 'import { cli } from "../../example/cli.ts";',
  "src/setup/dependency.ts": 'import { parse } from "semver";',
  "src/setup/bare-builtin.ts": 'import { join } from "path";',
};

let flagged: string[];
let project: string;

beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), "agentcli-boundary-"));
  cpSync(join(repo, "biome.jsonc"), join(project, "biome.jsonc"));
  for (const [path, line] of Object.entries(FILES)) {
    mkdirSync(join(project, dirname(path)), { recursive: true });
    writeFileSync(
      join(project, path),
      `${line}\nexport const used = [${line.match(/\{ (\w+) \}/)?.[1]}];\n`,
    );
  }
  const { stdout, stderr } = spawnSync(
    join(repo, "node_modules/.bin/biome"),
    ["lint", "--vcs-enabled=false", "--max-diagnostics=none", "."],
    { cwd: project, encoding: "utf8" },
  );
  flagged = [
    ...`${stdout}${stderr}`.matchAll(/^(\S+):\d+:\d+ lint\/style\/noRestrictedImports/gm),
  ].map(([, path]) => path ?? "");
});

afterAll(() => {
  rmSync(project, { recursive: true, force: true });
});

test("the rest of src may not import src/setup", () => {
  expect(flagged).toContain("src/cli-imports-setup.ts");
  expect(flagged).toContain("src/cli-imports-setup-file.ts");
  expect(flagged).toContain("src/cli-imports-setup-by-long-path.ts");
  expect(flagged).toContain("src/nested/imports-setup.ts");
  expect(flagged).toContain("src/cli-imports-setup-entry.ts");
  expect(flagged).not.toContain("src/cli-imports-own-module.ts");
});

test("src/setup imports only the public entry, the config folder, its own files, zod and node: builtins", () => {
  expect(flagged.filter((path) => path.startsWith("src/setup/")).sort()).toEqual([
    "src/setup/bare-builtin.ts",
    "src/setup/core-by-long-path.ts",
    "src/setup/core-module.ts",
    "src/setup/dependency.ts",
    "src/setup/example.ts",
  ]);
});
