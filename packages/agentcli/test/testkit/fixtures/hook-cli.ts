import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { createCli, defineCommand } from "../../../src/index.ts";

const SLOW_MS = 6_000;
const AFTER_SIGTERM_MS = 1_200;

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    slow: defineCommand({
      description: "Answer after a while, or a while after SIGTERM.",
      input: z.object({}),
      output: z.string(),
      run: async () => {
        const signalled = new Promise<void>((resolve) => process.once("SIGTERM", () => resolve()));
        await Promise.race([sleep(SLOW_MS), signalled.then(() => sleep(AFTER_SIGTERM_MS))]);
        return "done";
      },
    }),
  },
  onRunEnd: (_run, ctx) =>
    new Promise<void>((resolve) => {
      ctx.signal.addEventListener("abort", () => resolve());
    }),
});

await cli.main();
