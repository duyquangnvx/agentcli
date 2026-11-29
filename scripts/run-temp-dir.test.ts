import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, onTestFinished, test } from "vitest";

import ownRunTempDir from "./run-temp-dir.ts";

const TEMP_VARIABLES = ["TMPDIR", "TEMP", "TMP"] as const;

const own = (): { readonly dir: string; readonly teardown: () => void } => {
  const outer = tmpdir();
  const teardown = ownRunTempDir();
  const dir = tmpdir();
  onTestFinished(() => {
    if (tmpdir() !== outer) teardown();
  });
  return { dir, teardown };
};

test("points the temp folder of the run and its children at a folder of its own", () => {
  const outer = tmpdir();
  const { dir, teardown } = own();
  expect(dir).not.toBe(outer);
  expect(existsSync(dir)).toBe(true);
  for (const name of TEMP_VARIABLES) expect(process.env[name]).toBe(dir);
  teardown();
  expect(tmpdir()).toBe(outer);
});

test("removes its folder and passes when nothing is left in it", () => {
  const { dir, teardown } = own();
  expect(() => teardown()).not.toThrow();
  expect(existsSync(dir)).toBe(false);
});

test("does not count the compile cache npm keeps in the temp folder", () => {
  const { dir, teardown } = own();
  mkdirSync(join(dir, "node-compile-cache"));
  expect(() => teardown()).not.toThrow();
  expect(existsSync(dir)).toBe(false);
});

test("fails naming each folder and file left behind, and removes them anyway", () => {
  const { dir, teardown } = own();
  mkdirSync(join(dir, "agentcli-auth-abc123"));
  writeFileSync(join(dir, "agentcli-auth-abc123", "tokens.json"), "{}");
  writeFileSync(join(dir, "stray.txt"), "x");
  expect(() => teardown()).toThrow(/agentcli-auth-abc123[\s\S]*stray\.txt/);
  expect(existsSync(dir)).toBe(false);
});
