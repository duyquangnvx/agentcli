import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { API_URL, github } from "../github.ts";

const API_ORIGIN = new URL(API_URL).origin;
const OFF_API = "The path must start with / and stay on GitHub's API, such as /user";

const ApiPath = z
  .templateLiteral(["/", z.string()], { error: OFF_API })
  .refine((path) => URL.parse(path, API_URL)?.origin === API_ORIGIN, { error: OFF_API })
  .describe("The path on api.github.com, such as /user");

const QueryItem = z
  .string()
  .regex(/^[^=]+=/, { error: "Each --query item is key=value, such as state=open" });

const queryOf = (items: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    items.map((item) => {
      const at = item.indexOf("=");
      return [item.slice(0, at), item.slice(at + 1)];
    }),
  );

export const apiGet = defineCommand({
  description:
    "Send a GET to a path on GitHub's REST API and return the response body, for a read gh-agent has no command for.",
  input: z.object({
    path: ApiPath,
    query: z
      .array(QueryItem)
      .default([])
      .describe("Query parameters as key=value, such as state=open,per_page=100,page=2"),
  }),
  positionals: ["path"],
  output: z.unknown(),
  uses: { github },
  run: ({ path, query }, ctx) =>
    ctx.github.request({ method: "GET", path, query: queryOf(query), output: z.unknown() }),
});
