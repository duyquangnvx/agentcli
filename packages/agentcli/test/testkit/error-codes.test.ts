import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { SPAWN_TEST_MS, test } from "./fake.ts";

const resourceCli = fileURLToPath(new URL("./fixtures/resource-cli.ts", import.meta.url));

test(
  "a code a used Resource declares counts as declared",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", resourceCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toEqual(
      expect.arrayContaining(["error-line", "internal-error", "undeclared-code"]),
    );
  },
  SPAWN_TEST_MS,
);
