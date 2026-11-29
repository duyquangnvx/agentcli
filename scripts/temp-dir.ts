import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, onTestFinished } from "vitest";

const REMOVE_RETRIES = 5;

const remove = (dir: string): Promise<void> =>
  rm(dir, { recursive: true, force: true, maxRetries: REMOVE_RETRIES });

/** Makes a temp folder that is removed when the calling test finishes, whether it passes or fails. Call it inside a test. */
export const tempDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => remove(dir));
  return dir;
};

/** Makes a temp folder at module load or in a suite, removed after the enclosing file or suite finishes. */
export const fileTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  afterAll(() => remove(dir));
  return dir;
};
