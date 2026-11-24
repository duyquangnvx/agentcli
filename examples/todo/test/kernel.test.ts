import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const KERNEL_SOURCE_ENTRY = fileURLToPath(
  new URL("../../../packages/agentcli/src/index.ts", import.meta.url),
);

test("the kernel's public entry resolves by package name to its source, with no build", async () => {
  expect(fileURLToPath(import.meta.resolve("@duyquangnvx/agentcli"))).toBe(KERNEL_SOURCE_ENTRY);
  await expect(import("@duyquangnvx/agentcli")).resolves.toBeDefined();
});
