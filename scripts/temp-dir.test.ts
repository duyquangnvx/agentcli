import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { fileTempDir, tempDir } from "./temp-dir.ts";

describe("tempDir", () => {
  let made = "";

  test("makes an empty folder the test can write into", async () => {
    made = await tempDir("agentcli-temp-");
    await writeFile(join(made, "file"), "x");
    expect(existsSync(join(made, "file"))).toBe(true);
  });

  test("removes the folder once the test that made it finishes", () => {
    expect(made).not.toBe("");
    expect(existsSync(made)).toBe(false);
  });

  test.fails("still removes it when the test fails", async () => {
    made = await tempDir("agentcli-temp-");
    expect(existsSync(made)).toBe(true);
    throw new Error("the test fails");
  });

  test("so the failed test's folder is gone too", () => {
    expect(existsSync(made)).toBe(false);
  });
});

describe("fileTempDir", () => {
  const shared = fileTempDir("agentcli-shared-");

  test("makes a folder at load that lasts across the file's tests", async () => {
    await writeFile(join(shared, "file"), "x");
    expect(existsSync(join(shared, "file"))).toBe(true);
  });

  test("keeps it until the file's tests finish", () => {
    expect(existsSync(join(shared, "file"))).toBe(true);
  });
});
