import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { testWithTestkit } from "../platform.ts";

const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));
const CONFORMANCE_TIMEOUT_MS = 60_000;

testWithTestkit(
  "the fixture CLI, spawned, passes checkConformance with nothing skipped",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", bin],
    });
    expect(failures).toEqual([]);
    expect(ran).toEqual([
      "deadline",
      "output-limit",
      "schema",
      "help",
      "version",
      "stdout-json",
      "stdout-binary",
      "content-in-data",
      "error-line",
      "internal-error",
      "undeclared-code",
      "no-ansi",
      "usage-exit",
      "stdin-closed",
      "pipe-closed",
      "destructive-guard",
      "framework-line-first",
    ]);
  },
  CONFORMANCE_TIMEOUT_MS,
);
