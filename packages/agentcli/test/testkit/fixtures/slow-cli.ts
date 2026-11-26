import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../../../src/index.ts";

const SLOW_MS = 6_000;
const traceFile = process.env.SLOW_CLI_TRACE;
const disposeMs = Number(process.env.SLOW_CLI_DISPOSE_MS ?? "0");
const trace: { mainAt?: number; readyAt?: number; sigtermAt?: number } = {};
const now = () => performance.timeOrigin + performance.now();

if (traceFile !== undefined) {
  process.on("SIGTERM", () => {
    trace.sigtermAt = now();
  });
  process.on("exit", (exitCode) => {
    appendFileSync(traceFile, `${JSON.stringify({ ...trace, exitAt: now(), exitCode })}\n`);
  });
}

const conn = defineResource({
  create: () => "conn",
  dispose: () => sleep(disposeMs),
});

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    slow: defineCommand({
      description: "Answer after a while, deaf to signals.",
      input: z.object({}),
      output: z.string(),
      uses: { conn },
      run: async () => {
        trace.readyAt = now();
        await sleep(SLOW_MS);
        return "done";
      },
    }),
  },
});

trace.mainAt = now();
await cli.main();
