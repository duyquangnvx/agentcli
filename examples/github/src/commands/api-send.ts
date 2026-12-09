import { defineCommand } from "@duyquangnvx/agentcli";
import type { Method } from "@duyquangnvx/agentcli/http";
import { z } from "zod";

import { github, githubPath } from "../github.ts";

const Data = z
  .union([z.record(z.string(), z.json()), z.array(z.json())], {
    error: "must be a JSON object or array",
  })
  .optional()
  .describe(
    'The JSON body, an object or array, or none when absent; from a file or stdin, pass --input @file or --input - holding {"data": …}',
  );

const Answer = z.unknown().describe("GitHub's response body, or null when it is empty");

const send = (method: Exclude<Method, "GET" | "DELETE">) =>
  defineCommand({
    summary: `Send a ${method} to a path on GitHub's REST API.`,
    description: `Send a ${method}, with a JSON body when given, to a path on GitHub's REST API and return the response body.`,
    effect: "write",
    target: "path",
    input: z.object({ path: githubPath, data: Data }),
    output: Answer,
    positionals: ["path"],
    uses: { github },
    plan: ({ path, data }) => ({ method, path, ...(data === undefined ? {} : { body: data }) }),
    apply: (call, ctx) => ctx.github.request({ ...call, output: Answer }),
  });

export const post = send("POST");
export const patch = send("PATCH");
export const put = send("PUT");

export const remove = defineCommand({
  summary: "Send a DELETE to a path on GitHub's REST API and return the response body.",
  effect: "destructive",
  target: "path",
  input: z.object({ path: githubPath }),
  output: Answer,
  positionals: ["path"],
  uses: { github },
  plan: ({ path }) => ({ method: "DELETE" as const, path }),
  apply: (call, ctx) => ctx.github.request({ ...call, output: Answer }),
});
