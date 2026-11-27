import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";

import { isInstall, machine, runOn } from "./machine.ts";

const RUNS = 20;
const MAX_DEPTH = 5;

const obstacle = fc.integer({ min: 1, max: MAX_DEPTH }).chain((depth) =>
  fc.record({
    depth: fc.constant(depth),
    at: fc.integer({ min: 0, max: depth - 1 }),
    kind: fc.constantFrom("file", "dangling symlink", "missing folder"),
  }),
);

test("setup --dry-run names the first component from the root in a links folder's way, and installs nothing", async () => {
  await fc.assert(
    fc.asyncProperty(obstacle, async ({ depth, at, kind }) => {
      const m = await machine();
      try {
        const base = join(m.root, "links");
        const parts = Array.from({ length: depth }, (_, i) => `level-${i}`);
        const blocked = join(base, ...parts.slice(0, at + 1));
        await mkdir(join(blocked, ".."), { recursive: true });
        if (kind === "file") await writeFile(blocked, "not a folder");
        if (kind === "dangling symlink") await symlink(join(m.root, "nowhere"), blocked, "dir");
        const folder = join(base, ...parts);
        const r = await runOn(m, ["setup", "--dry-run"], { links: [folder] }, m.packageDir);
        expect(m.calls.filter(isInstall)).toHaveLength(0);
        if (kind === "missing folder") {
          expect(r.error).toBeUndefined();
          return;
        }
        expect(r.error?.code).toBe("SKILL_CONFLICT");
        expect(r.error?.details).toEqual({ path: blocked });
      } finally {
        await rm(m.root, { recursive: true, force: true });
      }
    }),
    { numRuns: RUNS },
  );
});
