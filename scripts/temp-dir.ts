import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, onTestFinished } from "vitest";

import { REMOVE_DIR } from "./remove-dir.ts";

const remove = (dir: string): Promise<void> => rm(dir, REMOVE_DIR);

export const tempDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => remove(dir));
  return dir;
};

export const fileTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  afterAll(() => remove(dir));
  return dir;
};
