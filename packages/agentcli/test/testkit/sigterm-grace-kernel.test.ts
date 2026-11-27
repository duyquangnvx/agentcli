import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";
import { z } from "zod";

import { checkConformance } from "../../src/testkit/index.ts";
import { KILLED_BY_SIGTERM, SPAWN_TEST_MS, test } from "./fake.ts";

const slowCli = fileURLToPath(new URL("./fixtures/slow-cli.ts", import.meta.url));
const CANCEL_GRACE_MS = 2_000;
const SIGTERM_AFTER_READY_MS = 2_000;

const Trace = z.object({
  mainAt: z.number(),
  readyAt: z.number(),
  sigtermAt: z.number(),
  exitAt: z.number(),
  exitCode: z.number(),
});

const SLOW_DISPOSE_MS = 1_300;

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
      const signalled = (await readFile(traceFile, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
        .filter((line) => z.object({ sigtermAt: z.number() }).safeParse(line).success)
        .map((line) => Trace.parse(line));
      const [{ mainAt, readyAt, sigtermAt, exitAt, exitCode }] = z.tuple([Trace]).parse(signalled);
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
      const signalled = (await readFile(traceFile, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
        .filter((line) => z.object({ sigtermAt: z.number() }).safeParse(line).success)
        .map((line) => Trace.parse(line));
      const [{ sigtermAt, exitAt, exitCode }] = z.tuple([Trace]).parse(signalled);
      expect(exitAt - sigtermAt).toBeGreaterThanOrEqual(CANCEL_GRACE_MS + SLOW_DISPOSE_MS);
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

const hookCli = fileURLToPath(new URL("./fixtures/hook-cli.ts", import.meta.url));

test(
  "a CLI whose command ends 1.2 s after SIGTERM, with an onRunEnd that waits for its signal, passes sigterm-grace",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", hookCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("sigterm-grace");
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
