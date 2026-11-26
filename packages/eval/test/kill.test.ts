import { spawn } from "node:child_process";

import { expect, test } from "vitest";

import { killTree } from "../src/claude.ts";
import { eventually, isRunning } from "./eval-batch.ts";

const UNDER_A_SECOND_MS = 1_000;

test("killTree ends a tree that ignores SIGTERM, in under a second", async () => {
  const root = spawn(
    "/bin/sh",
    ["-c", "trap '' TERM; /bin/sh -c \"trap '' TERM; sleep 1000 & echo \\$!; wait\" & wait"],
    { detached: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  const grandchild = await new Promise<number>((resolve) =>
    root.stdout.once("data", (pid: Buffer) => resolve(Number(String(pid).trim()))),
  );
  const pid = root.pid ?? 0;
  const startedAt = performance.now();
  await killTree(pid);
  expect(performance.now() - startedAt).toBeLessThan(UNDER_A_SECOND_MS);
  await eventually(() => !isRunning(pid) && !isRunning(grandchild), "the tree is dead");
});
