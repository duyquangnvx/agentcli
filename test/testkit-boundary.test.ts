import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

const repo = join(import.meta.dirname, "..");

const FILES: Record<string, string> = {
  "src/cli-imports-testkit.ts": 'import { checkConformance } from "./testkit/index.ts";',
  "src/cli-imports-testkit-file.ts": 'import { checkConformance } from "./testkit/conformance.ts";',
  "src/nested/imports-testkit.ts": 'import { checkConformance } from "../testkit/index.ts";',
  "src/cli-imports-testkit-entry.ts":
    'import { checkConformance } from "@duyquangnvx/agentcli/testkit";',
  "src/testkit/public-entry.ts": 'import { createCli } from "../index.ts";',
  "src/testkit/own-file.ts": 'import { checkConformance } from "./conformance.ts";',
  "src/testkit/zod.ts": 'import { z } from "zod";',
  "src/testkit/builtin.ts": 'import { spawn } from "node:child_process";',
  "src/testkit/parser.ts": 'import { resolve } from "../command-line.ts";',
  "src/testkit/core-module.ts": 'import { invoke } from "../invoke.ts";',
  "src/testkit/dependency.ts": 'import { parse } from "semver";',
  "src/testkit/docs.ts": 'import { resolve } from "../command-line.ts";',
};

let flagged: string[];
let project: string;

beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), "agentcli-testkit-boundary-"));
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

test("the rest of src may not import src/testkit", () => {
  expect(flagged.filter((path) => !path.startsWith("src/testkit/")).sort()).toEqual([
    "src/cli-imports-testkit-entry.ts",
    "src/cli-imports-testkit-file.ts",
    "src/cli-imports-testkit.ts",
    "src/nested/imports-testkit.ts",
  ]);
});

test("src/testkit imports only the public entry, its own files, zod and node: builtins", () => {
  expect(flagged.filter((path) => path.startsWith("src/testkit/")).sort()).toEqual([
    "src/testkit/core-module.ts",
    "src/testkit/dependency.ts",
    "src/testkit/parser.ts",
  ]);
});
