import { z } from "zod";

import { createCli, defineCommand } from "../../../src/index.ts";

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    notes: defineCommand({
      description: "List notes carrying a tag.",
      input: z.object({ tag: z.string().describe("The tag") }),
      output: z.array(z.string()),
      list: { limit: 50 },
      examples: [{ input: { tag: "it's a b" } }],
      run: ({ tag, limit }, ctx) =>
        limit < 2 ? ctx.page([tag], "it's next") : [tag, `${tag} too`],
    }),
    forget: defineCommand({
      description: "Forget a note.",
      input: z.object({ name: z.string().describe("The note") }),
      output: z.string(),
      positionals: ["name"],
      effect: "destructive",
      target: "name",
      examples: [{ input: { name: "it's done" } }],
      plan: ({ name }) => ({ forget: name }),
      apply: ({ forget }) => forget,
    }),
  },
});

await cli.main();
