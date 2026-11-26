import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { createCli, defineCommand } from "../../../src/index.ts";

const START_MS = 3_500;

await sleep(START_MS);

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    quick: defineCommand({
      description: "Answer at once, after a slow start.",
      input: z.object({}),
      output: z.string(),
      run: () => "done",
    }),
  },
});

await cli.main();
