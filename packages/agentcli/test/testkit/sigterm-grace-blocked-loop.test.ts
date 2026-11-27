import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect } from "vitest";

import { check, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

const OUTLASTS_CANDIDATE_MS = 3_500;
const SHOW_ONLY = { ...SCHEMA, commands: SCHEMA.commands.filter((c) => c.command === "show") };
const BLOCKED_MS = 3_500;
const POLL_MS = 10;

const blockEventLoopFor = (ms: number): void => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

test(
  "a call that exits 143 2150 ms after SIGTERM passes sigterm-grace though the testkit's event loop was blocked across the deadline",
  async ({ at }) => {
    const marker = join(at.dir, "sigterm");
    const watch = setInterval(() => {
      if (!existsSync(marker)) return;
      clearInterval(watch);
      blockEventLoopFor(BLOCKED_MS);
    }, POLL_MS);
    try {
      const { ran, failures } = await check(
        at,
        `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
process.on("SIGTERM", () => {
  clearTimeout(done);
  appendFileSync(${JSON.stringify(marker)}, "");
  setTimeout(() => process.exit(143), 2150);
});`,
        { schema: SHOW_ONLY },
      );
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
    } finally {
      clearInterval(watch);
    }
  },
  SPAWN_TEST_MS,
);
