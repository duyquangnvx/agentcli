import { setTimeout as sleep } from "node:timers/promises";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const SLOW_MS = 4_000;

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    slow: defineCommand({
      description: "Answer after a while, deaf to signals.",
      input: z.object({}),
      output: z.string(),
      run: async () => {
        await sleep(SLOW_MS);
        return "done";
      },
    }),
  },
});

await cli.main();
