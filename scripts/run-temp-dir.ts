import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUN_PREFIX = "agentcli-test-run-";
const REMOVE_RETRIES = 5;
// os.tmpdir() reads TMPDIR on POSIX and TEMP, then TMP, on Windows; workers and the processes they spawn inherit all three.
const TEMP_VARIABLES = ["TMPDIR", "TEMP", "TMP"] as const;
// npm enables Node's compile cache, which defaults to os.tmpdir()/node-compile-cache: a cache npm owns, not a test's leftover.
const SHARED_CACHES = new Set(["node-compile-cache"]);

export default function ownRunTempDir(): () => void {
  const dir = mkdtempSync(join(tmpdir(), RUN_PREFIX));
  const previous = TEMP_VARIABLES.map((name) => [name, process.env[name]] as const);
  for (const name of TEMP_VARIABLES) process.env[name] = dir;
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const left = readdirSync(dir)
      .filter((name) => !SHARED_CACHES.has(name))
      .toSorted();
    rmSync(dir, { recursive: true, force: true, maxRetries: REMOVE_RETRIES });
    if (left.length > 0) {
      throw new Error(
        `The tests left ${left.length} entries in the run's temp folder ${dir}, now removed. Remove each temp folder a test makes, with tempDir or fileTempDir from scripts/temp-dir.ts:\n${left.join("\n")}`,
      );
    }
  };
}
