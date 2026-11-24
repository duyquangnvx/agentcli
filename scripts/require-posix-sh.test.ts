import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const vitest = join(
  dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "vitest.mjs",
);
const SHELL_FREE_SUITE = "packages/agentcli/test/clock.test.ts";
const MISSING_SH = "The tests need a POSIX sh on PATH";

const withPath = (path: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"),
  ),
  PATH: path,
});

test("without sh on PATH, vitest stops before any test with one message saying how to get it", () => {
  const empty = mkdtempSync(join(tmpdir(), "no-sh-"));
  try {
    const result = spawnSync(process.execPath, [vitest, "run", SHELL_FREE_SUITE], {
      cwd: root,
      env: withPath(empty),
      encoding: "utf8",
    });
    const output = result.stdout + result.stderr;

    expect(result.status).not.toBe(0);
    expect(output.split(MISSING_SH)).toHaveLength(2);
    expect(output).toContain("Git Bash");
    expect(output).not.toContain("spawn sh ENOENT");
    expect(output).not.toMatch(/Test Files .* passed/u);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
