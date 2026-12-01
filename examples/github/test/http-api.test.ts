import { fileURLToPath } from "node:url";

import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { z } from "zod";

import { github } from "../github.ts";
import { fakeGitHub, PERSONAL_ACCESS_TOKEN } from "./fake-github.ts";

const comment = defineCommand({
  description:
    "Comment on an issue, to send a query and a JSON body through the GitHub API client.",
  effect: "write",
  input: z.object({}),
  output: z.unknown(),
  uses: { github },
  plan: () => ({ summary: "Comment on octocat/hello#1." }),
  apply: (_input, ctx) =>
    ctx.github.request({
      method: "POST",
      path: "/repos/octocat/hello/issues/1/comments",
      query: { per_page: "5", note: "a b&c" },
      body: { body: "Hi", labels: ["x"] },
      output: z.unknown(),
    }),
});

const cli = createCli({
  name: "gh-test",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { comment },
});

test("the client sends the method, the query and a JSON body to GitHub's API with the token", async () => {
  const github = fakeGitHub();
  const r = await cli.run(["comment"], {
    env: { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN },
    fetch: github.fetch,
  });
  expect([r.exitCode, r.error?.code]).toEqual([3, "NOT_FOUND"]);
  const [sent] = github.requests;
  expect([sent?.method, sent?.url, sent?.text]).toEqual([
    "POST",
    "https://api.github.com/repos/octocat/hello/issues/1/comments?per_page=5&note=a+b%26c",
    '{"body":"Hi","labels":["x"]}',
  ]);
  expect(sent?.headers.get("content-type")).toBe("application/json");
  expect(sent?.headers.get("authorization")).toBe(`Bearer ${PERSONAL_ACCESS_TOKEN}`);
});
