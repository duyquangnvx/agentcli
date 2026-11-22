import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const SLOW_MS = 6_000;
const traceFile = process.env.SLOW_CLI_TRACE;
const trace: { readyAt?: number; sigtermAt?: number } = {};
const now = () => performance.timeOrigin + performance.now();

if (traceFile !== undefined) {
  process.on("SIGTERM", () => {
    trace.sigtermAt = now();
  });
  process.on("exit", (exitCode) => {
    appendFileSync(traceFile, `${JSON.stringify({ ...trace, exitAt: now(), exitCode })}\n`);
  });
}

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    slow: defineCommand({
      description: "Answer after a while, deaf to signals.",
      input: z.object({}),
      output: z.string(),
      run: async () => {
        trace.readyAt = now();
        await sleep(SLOW_MS);
        return "done";
      },
    }),
  },
});

await cli.main();
