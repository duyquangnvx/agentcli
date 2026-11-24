import { z } from "zod";

import { createCli, defineCommand } from "../../../src/index.ts";

const Deploy = z.object({ id: z.string(), state: z.enum(["running", "succeeded"]) });

const status = defineCommand({
  description: "Show a deploy, waiting until it finishes.",
  input: z.object({ id: z.string().describe("The deploy's id") }),
  output: Deploy,
  positionals: ["id"],
  job: { done: (deploy) => deploy.state !== "running" },
  examples: [{ input: { id: "d-1" } }],
  run: ({ id }) => ({ id, state: "running" as const }),
});

const start = defineCommand({
  description: "Start a deploy and wait until it finishes.",
  input: z.object({ app: z.string().describe("The app to deploy") }),
  effect: "write",
  positionals: ["app"],
  job: { resume: status },
  examples: [{ input: { app: "web" } }],
  plan: ({ app }) => ({ deploy: app }),
  apply: (_plan, ctx) => ctx.resume({ id: "d-1" }),
});

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: { deploy: { status, start } },
});

await cli.main();
