import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { KILLED_BY_SIGTERM, SPAWN_TEST_MS, test } from "./fake.ts";
import { CANCEL_GRACE_MS, SLOW_DISPOSE_MS, signalledRun, slowCli } from "./slow-cli-trace.ts";

const forwardingLauncher = fileURLToPath(
  new URL("./fixtures/forwarding-launcher.ts", import.meta.url),
);

test(
  "a CLI on the kernel run through a launcher that forwards SIGTERM gets one SIGTERM, completes its shutdown, and passes sigterm-grace",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-launcher-"));
    try {
      const traceFile = join(dir, "trace.ndjson");
      const { ran, failures } = await checkConformance({
        command: [
          process.execPath,
          forwardingLauncher,
          process.execPath,
          "--conditions=source",
          slowCli,
        ],
        env: { SLOW_CLI_TRACE: traceFile, SLOW_CLI_DISPOSE_MS: String(SLOW_DISPOSE_MS) },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
      const { sigtermAt, exitAt, exitCode } = await signalledRun(traceFile);
      expect(exitAt - sigtermAt).toBeGreaterThanOrEqual(CANCEL_GRACE_MS + SLOW_DISPOSE_MS);
      expect(exitCode).toBe(143);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

const tsx = fileURLToPath(new URL("../../../../node_modules/.bin/tsx", import.meta.url));

test(
  "a CLI on the kernel run through the tsx launcher signals ready through it and passes sigterm-grace",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-tsx-"));
    try {
      const { ran, failures } = await checkConformance({
        command: [tsx, slowCli],
        env: { SLOW_CLI_TRACE: join(dir, "trace.ndjson") },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

test(
  "a CLI run by a shell that does not exec it fails sigterm-grace, saying the command's own process died from the signal",
  async () => {
    const { failures } = await checkConformance({
      command: [
        "/bin/sh",
        "-c",
        '"$0" "$@"; exit $?',
        process.execPath,
        "--conditions=source",
        slowCli,
      ],
    });
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: ["slow"],
        expected: "an exit of its own after SIGTERM, not death by the signal",
        actual: expect.stringMatching(KILLED_BY_SIGTERM),
      },
    ]);
  },
  SPAWN_TEST_MS,
);
