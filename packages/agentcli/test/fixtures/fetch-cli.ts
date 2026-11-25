import { z } from "zod";

import { createCli, defineCommand } from "../../src/index.ts";

const cli = createCli({
  name: "fetcher",
  version: "1.0.0",
  commands: {
    get: defineCommand({
      description: "GET a URL and print its status and body.",
      input: z.object({ url: z.string().describe("Where to send it") }),
      positionals: ["url"],
      examples: [{ input: { url: "https://localhost/" } }],
      async run(input, ctx) {
        const response = await ctx.fetch(input.url);
        return { status: response.status, body: await response.text() };
      },
    }),
  },
});

await cli.main();
