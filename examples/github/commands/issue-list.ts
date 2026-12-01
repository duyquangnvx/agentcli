import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { github } from "../github.ts";

const GITHUB_MAX_PER_PAGE = 100;
const GITHUB_DEFAULT_PER_PAGE = 30;

const DOT_SEGMENTS: ReadonlySet<string> = new Set([".", ".."]);

const Repo = z
  .string()
  .transform((repo, ctx) => {
    const parts = repo.split("/");
    if (parts.length !== 2 || parts.some((part) => part === "" || DOT_SEGMENTS.has(part))) {
      ctx.addIssue({
        code: "custom",
        message:
          "--repo is owner/repo, two names split by one /, neither . nor .., such as octocat/hello",
      });
      return z.NEVER;
    }
    return parts.map(encodeURIComponent).join("/");
  })
  .describe("The repository as owner/repo, such as octocat/hello");

const Issue = z.object({
  number: z.number().describe("The issue's number in its repository"),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  user: z
    .object({ login: z.string() })
    .nullable()
    .describe("Who opened it, null for a deleted account"),
  labels: z.array(z.object({ name: z.string() })),
  comments: z.number().describe("How many comments it has"),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string().describe("The issue's page on github.com"),
  pull_request: z
    .object({ html_url: z.string() })
    .optional()
    .describe("Present when the issue is a pull request, which GitHub lists among issues"),
});

export const issueList = defineCommand({
  description:
    "List a repository's issues, newest first, with their summary fields; GitHub lists pull requests among them.",
  input: z.object({
    repo: Repo,
    state: z.enum(["open", "closed", "all"]).default("open").describe("Which issues to list"),
  }),
  output: z.array(Issue),
  list: { limit: GITHUB_DEFAULT_PER_PAGE },
  uses: { github },
  examples: [
    { input: { repo: "octocat/hello" } },
    { description: "Closed issues too", input: { repo: "octocat/hello", state: "all" } },
  ],
  async run({ repo, state, limit, cursor }, ctx) {
    const { items, cursor: next } = await ctx.github.list({
      path: `/repos/${repo}/issues`,
      query: { state, per_page: String(Math.min(limit, GITHUB_MAX_PER_PAGE)) },
      cursor,
      output: z.array(Issue),
    });
    return next === undefined ? items : ctx.page(items, next);
  },
});
