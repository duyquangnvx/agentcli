import { fileURLToPath } from "node:url";

import { checkConformance } from "@duyquangnvx/agentcli/testkit";
import { expect, test } from "vitest";

const ghAgent = fileURLToPath(new URL("../src/gh-agent.ts", import.meta.url));
const CONFORMANCE_TIMEOUT_MS = 60_000;

// oxlint-disable-next-line vitest/no-disabled-tests -- checkConformance rejects win32, as the testkit reference states.
const testWithTestkit = test.skipIf(process.platform === "win32");

testWithTestkit(
  "gh-agent's bin, spawned as it is declared, passes checkConformance with no network, setup and update skipped",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [ghAgent],
      skip: ["setup", "update"],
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
      "list-limit",
      "destructive-guard",
      "framework-line-first",
    ]);
  },
  CONFORMANCE_TIMEOUT_MS,
);
