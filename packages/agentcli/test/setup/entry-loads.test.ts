import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { modulesLoadedBy } from "../../../../scripts/modules-loaded.ts";

const packageDir = fileURLToPath(new URL("../..", import.meta.url));

test("importing the setup entry loads no yaml module", async () => {
  const { loaded } = await modulesLoadedBy(
    [
      "--conditions=source",
      "--input-type=module",
      "-e",
      'await import("@duyquangnvx/agentcli/setup");',
    ],
    { cwd: packageDir },
  );

  expect(loaded.some((url) => url.endsWith("/src/setup/index.ts"))).toBe(true);
  expect(loaded.filter((url) => url.includes("/node_modules/yaml/"))).toEqual([]);
});
