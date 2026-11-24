import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";

const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));
const CONFORMANCE_TIMEOUT_MS = 60_000;

test.skipIf(process.platform === "win32")(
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
      "stdout-json",
      "error-line",
      "internal-error",
      "undeclared-code",
      "no-ansi",
      "usage-exit",
      "stdin-closed",
      "pipe-closed",
      "framework-line-first",
    ]);
  },
  CONFORMANCE_TIMEOUT_MS,
);
