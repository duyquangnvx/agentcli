import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { github, githubPath } from "../github.ts";

const SEPARATOR = "=";

const QueryItem = z.string().transform((item, ctx): readonly [string, string] => {
  const [key = "", ...rest] = item.split(SEPARATOR);
  if (key === "" || rest.length === 0) {
    ctx.addIssue({ code: "custom", message: "Each --query item is key=value, such as state=open" });
    return z.NEVER;
  }
  return [key, rest.join(SEPARATOR)];
});

export const apiGet = defineCommand({
  description:
    "Send a GET to a path on GitHub's REST API and return the response body, for a read gh-agent has no command for.",
  input: z.object({
    path: githubPath,
    query: z
      .array(QueryItem)
      .default([])
      .transform((items) => Object.fromEntries(items))
      .describe("Query parameters as key=value, such as state=open,per_page=100,page=2"),
  }),
  positionals: ["path"],
  output: z.unknown(),
  uses: { github },
  run: ({ path, query }, ctx) =>
    ctx.github.request({ method: "GET", path, query, output: z.unknown() }),
});
