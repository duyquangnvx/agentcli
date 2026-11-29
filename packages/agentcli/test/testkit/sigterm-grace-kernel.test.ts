import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { SPAWN_TEST_MS, test } from "./fake.ts";
import { CANCEL_GRACE_MS, SLOW_DISPOSE_MS, signalledRun, slowCli } from "./slow-cli-trace.ts";

const SIGTERM_AFTER_READY_MS = 2_000;

test.each([
  ["", 0],
  [`, its Resource taking ${SLOW_DISPOSE_MS} ms to dispose,`, SLOW_DISPOSE_MS],
])(
  "a CLI on the kernel, ready before SIGTERM and ignoring it past the grace%s exits 143 and passes sigterm-grace, signalled 2 s after it is ready",
  async (_, disposeMs) => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-slow-"));
    try {
      const traceFile = join(dir, "trace.ndjson");
      const { ran, failures } = await checkConformance({
        command: [process.execPath, "--conditions=source", slowCli],
        env: { SLOW_CLI_TRACE: traceFile, SLOW_CLI_DISPOSE_MS: String(disposeMs) },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
      const { mainAt, readyAt, sigtermAt, exitAt, exitCode } = await signalledRun(traceFile);
      expect(sigtermAt - mainAt).toBeGreaterThanOrEqual(SIGTERM_AFTER_READY_MS);
      expect(readyAt).toBeLessThan(sigtermAt);
      expect(exitAt - sigtermAt).toBeGreaterThanOrEqual(CANCEL_GRACE_MS + disposeMs);
      expect(exitCode).toBe(143);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

const slowStartCli = fileURLToPath(new URL("./fixtures/slow-start-cli.ts", import.meta.url));

test(
  "a CLI on the kernel that starts slowly, then ends at once, is not picked for sigterm-grace",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", slowStartCli],
    });
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);
