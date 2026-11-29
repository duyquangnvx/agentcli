import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { SPAWN_TEST_MS, test } from "./fake.ts";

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
