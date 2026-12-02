import { fileURLToPath } from "node:url";

import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { z } from "zod";

import { github } from "../src/github.ts";
import { fakeGitHub, PERSONAL_ACCESS_TOKEN } from "./fake-github.ts";

const OK = 200;

const Repo = z.object({ full_name: z.string() });

const repo = defineCommand({
  description: "Show a repository that may not exist, through the GitHub API client's find.",
  input: z.object({}),
  output: z.object({ repo: Repo.nullable() }),
  uses: { github },
  run: async (_input, ctx) => ({
    repo: (await ctx.github.find({ path: "/repos/octocat/hello", output: Repo })) ?? null,
  }),
});

const cli = createCli({
  name: "gh-test",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { repo },
});

const setUp = () => {
  const fake = fakeGitHub();
  const run = () =>
    cli.run(["repo"], { env: { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN }, fetch: fake.fetch });
  return { fake, run };
};

test("find returns the repository GitHub sent, and nothing for one GitHub answers 404", async () => {
  const { fake, run } = setUp();
  fake.answerApi({ status: OK, body: JSON.stringify({ full_name: "octocat/hello", id: 1 }) });

  const found = await run();
  const missing = await run();

  expect([found.exitCode, found.data]).toEqual([0, { repo: { full_name: "octocat/hello" } }]);
  expect([missing.exitCode, missing.data]).toEqual([0, { repo: null }]);
});

test("find fails a 403 for a spent rate limit RATE_LIMITED, through the github Resource's refine", async () => {
  const { fake, run } = setUp();
  fake.answerApi({ status: 403, headers: { "x-ratelimit-remaining": "0" } });

  const r = await run();

  expect([r.exitCode, r.error?.code]).toEqual([4, "RATE_LIMITED"]);
});
