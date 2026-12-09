import { defineCommand } from "@duyquangnvx/agentcli";
import type { Query } from "@duyquangnvx/agentcli/http";
import { z } from "zod";

import { API_URL, github, githubPath } from "../github.ts";
import { nextLink } from "../link.ts";

const API_ROOT = new URL(`${API_URL}/`);

interface Page {
  readonly path: `/${string}`;
  readonly query?: Query;
}

const pageOf = (cursor: string): Page | undefined => {
  const url = URL.parse(cursor);
  if (url?.origin !== API_ROOT.origin || !url.pathname.startsWith(API_ROOT.pathname)) {
    return undefined;
  }
  const path = githubPath.safeParse(`/${url.pathname.slice(API_ROOT.pathname.length)}`);
  if (!path.success) return undefined;
  const query: Record<string, string[]> = {};
  for (const [key, value] of url.searchParams) query[key] = [...(query[key] ?? []), value];
  return { path: path.data, query };
};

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
  summary: "List a repository's issues, newest first.",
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
    const page = cursor === undefined ? { path: `/repos/${repo}/issues` as const } : pageOf(cursor);
    if (!page) {
      throw ctx.fail("OFF_ORIGIN", `${JSON.stringify(cursor)} is not a cursor on GitHub's API.`, {
        hint: "Pass the next.cursor of the previous call, or drop --cursor to start over.",
      });
    }
    const { path, query } = page;
    const { data, headers } = await ctx.github.request({
      path,
      query: { ...query, state, per_page: Math.min(limit, GITHUB_MAX_PER_PAGE) },
      output: z.array(Issue),
      withHeaders: true,
    });
    const link = nextLink(headers.get("link") ?? "");
    if (!link.ok) {
      throw ctx.fail(
        "INVALID",
        `issue list cannot read the Link header GitHub sent for the next page; expected RFC 8288 links, such as <${API_URL}/…>; rel="next".`,
      );
    }
    if (link.next === undefined) return data;
    const next = URL.parse(link.next, `${API_URL}${path}`);
    if (!next || !pageOf(next.href)) {
      throw ctx.fail(
        "INVALID",
        `issue list got a next page from GitHub that is not on its API; expected a next URL under ${API_ROOT.href}.`,
      );
    }
    return ctx.page(data, next.href);
  },
});
