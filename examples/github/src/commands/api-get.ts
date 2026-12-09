import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { github, githubPath } from "../github.ts";

export const apiGet = defineCommand({
  summary: "GET a path on GitHub's REST API, for a read no command covers.",
  description:
    "Send a GET to a path on GitHub's REST API and return the response body, for a read gh-agent has no command for.",
  input: z.object({
    path: githubPath,
    query: z
      .record(z.string(), z.string())
      .default({})
      .describe("Query parameters, such as state=open"),
  }),
  positionals: ["path"],
  output: z.unknown(),
  uses: { github },
  run: ({ path, query }, ctx) => ctx.github.request({ path, query, output: z.unknown() }),
});
