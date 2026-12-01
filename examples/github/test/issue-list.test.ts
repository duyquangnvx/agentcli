import { expect, test } from "vitest";

import { cli } from "../cli.ts";
import { fakeGitHub, PERSONAL_ACCESS_TOKEN } from "./fake-github.ts";

const OK = 200;

const setUp = () => {
  const github = fakeGitHub();
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN }, fetch: github.fetch });
  return { github, run };
};

const issueOf = (number: number) => ({
  id: number * 1000,
  node_id: `I_${number}`,
  number,
  title: `Issue ${number}`,
  state: "open",
  user: { login: "octocat", id: 583231 },
  labels: [{ id: 1, name: "bug", color: "d73a4a" }],
  comments: 2,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
  html_url: `https://github.com/octocat/hello/issues/${number}`,
  body: "A long body gh-agent leaves out",
});

const summaryOf = (number: number) => ({
  number,
  title: `Issue ${number}`,
  state: "open",
  user: { login: "octocat" },
  labels: [{ name: "bug" }],
  comments: 2,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
  html_url: `https://github.com/octocat/hello/issues/${number}`,
});

const PAGE_2 = "https://api.github.com/repositories/1296269/issues?state=open&per_page=30&page=2";
const LAST = "https://api.github.com/repositories/1296269/issues?state=open&per_page=30&page=5";

test("issue list returns the open issues' summary fields, and no next on the last page", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: OK, body: JSON.stringify([issueOf(1), issueOf(2)]) });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect([r.exitCode, r.data, r.next]).toEqual([0, [summaryOf(1), summaryOf(2)], undefined]);
  expect(github.apiCalls().map((sent) => sent.url)).toEqual([
    "https://api.github.com/repos/octocat/hello/issues?state=open&per_page=30",
  ]);
});

test("issue list turns the Link header's next URL into the Cursor, and following next returns that page", async () => {
  const { github, run } = setUp();
  github.answerApi(
    {
      status: OK,
      headers: { link: `<${PAGE_2}>; rel="next", <${LAST}>; rel="last"` },
      body: JSON.stringify([issueOf(1)]),
    },
    { status: OK, body: JSON.stringify([issueOf(31)]) },
  );
  const first = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect(first.next).toEqual({
    command: `gh-agent issue list --repo octocat/hello --cursor '${PAGE_2}'`,
    cursor: PAGE_2,
  });
  const rest = await run(["issue", "list", "--repo", "octocat/hello", "--cursor", PAGE_2]);
  expect([rest.exitCode, rest.data, rest.next]).toEqual([0, [summaryOf(31)], undefined]);
  expect(github.apiCalls().map((sent) => sent.url)).toEqual([
    "https://api.github.com/repos/octocat/hello/issues?state=open&per_page=30",
    PAGE_2,
  ]);
});

test.each([
  [
    '<https://api.github.com/x?a=1,2>; rel="prev", <PAGE>; rel=next',
    "unquoted rel after a comma in a URL",
  ],
  ['<PAGE>; title="a, b; c"; rel="last next"', "a quoted title and several relation types"],
  ['<PAGE>; REL="Next"', "a relation in another case"],
  ['<PAGE>; rel="next", ', "an empty list element"],
])("issue list reads the next URL from %j (%s)", async (link) => {
  const { github, run } = setUp();
  github.answerApi({
    status: OK,
    headers: { link: link.replace("PAGE", PAGE_2) },
    body: JSON.stringify([issueOf(1)]),
  });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect(r.next?.cursor).toBe(PAGE_2);
});

test("issue list resolves a relative next URL against the page it asked for", async () => {
  const { github, run } = setUp();
  github.answerApi({
    status: OK,
    headers: { link: '</repositories/1296269/issues?page=2>; rel="next"' },
    body: JSON.stringify([issueOf(1)]),
  });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect(r.next?.cursor).toBe("https://api.github.com/repositories/1296269/issues?page=2");
});

test("issue list fails INVALID on a Link header it cannot read, rather than ending the list early", async () => {
  const { github, run } = setUp();
  github.answerApi({
    status: OK,
    headers: { link: `${PAGE_2}; rel="next"` },
    body: JSON.stringify([issueOf(1)]),
  });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    1,
    "INVALID",
    'GitHub answered GET /repos/octocat/hello/issues with a Link header the CLI cannot read; expected RFC 8288 links, such as <https://api.github.com/…>; rel="next".',
  ]);
});

test("issue list fails INVALID when GitHub's next URL is off its API's origin, so no next can send the token there", async () => {
  const { github, run } = setUp();
  github.answerApi({
    status: OK,
    headers: { link: '<https://evil.example/issues?page=2>; rel="next"' },
    body: JSON.stringify([issueOf(1)]),
  });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    1,
    "INVALID",
    "GitHub answered GET /repos/octocat/hello/issues with a next page off its API; expected a next URL on https://api.github.com.",
  ]);
});

test("issue list fails INVALID on a next URL on GitHub's origin that --cursor would refuse, rather than returning a Cursor that cannot continue", async () => {
  const { github, run } = setUp();
  github.answerApi({
    status: OK,
    headers: { link: '<https://api.github.com//evil.example/issues?page=2>; rel="next"' },
    body: JSON.stringify([issueOf(1)]),
  });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect([r.exitCode, r.error?.code, r.next]).toEqual([1, "INVALID", undefined]);
});

test.each([
  [10, "10"],
  [100, "100"],
  [500, "100"],
])(
  "issue list sends --limit %i as per_page=%s, GitHub's most being 100",
  async (limit, perPage) => {
    const { github, run } = setUp();
    github.answerApi({ status: OK, body: "[]" });
    await run(["issue", "list", "--repo", "octocat/hello", "--limit", String(limit)]);
    expect(github.apiCalls().map((sent) => new URL(sent.url).searchParams.get("per_page"))).toEqual(
      [perPage],
    );
  },
);

test("issue list with a Cursor sends the call's own --limit and --state, so a page never exceeds --limit", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: OK, body: "[]" });
  await run([
    "issue",
    "list",
    "--repo",
    "octocat/hello",
    "--state",
    "all",
    "--limit",
    "5",
    "--cursor",
    PAGE_2,
  ]);
  expect(github.apiCalls().map((sent) => sent.url)).toEqual([
    "https://api.github.com/repositories/1296269/issues?state=all&per_page=5&page=2",
  ]);
});

test.each([
  "https://evil.example/repositories/1/issues?page=2",
  "http://api.github.com/repositories/1/issues?page=2",
  "https://api.github.com.evil.example/issues",
  "https://api.github.com@evil.example/issues",
  "//evil.example/issues",
  "/\\evil.example/issues",
  "/repositories/1/issues?page=2",
  "not a url",
])(
  "issue list fails the Cursor %j as a Usage Error before sending anything, so the token never leaves GitHub's API",
  async (cursor) => {
    const { github, run } = setUp();
    const r = await run(["issue", "list", "--repo", "octocat/hello", "--cursor", cursor]);
    expect([r.exitCode, r.error?.code]).toEqual([2, "OFF_ORIGIN"]);
    expect(github.requests).toEqual([]);
  },
);

test.each([
  "octocat",
  "octocat/hello/extra",
  "octocat/..",
  "octocat/.",
  "../hello",
  "/hello",
  "octocat/",
])("issue list fails --repo %j as a Usage Error before sending anything", async (repo) => {
  const { github, run } = setUp();
  const r = await run(["issue", "list", "--repo", repo]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "INVALID_INPUT"]);
  expect(github.requests).toEqual([]);
});

test("issue list sends a --repo outside GitHub's naming percent-encoded, and GitHub's 404 fails NOT_FOUND", async () => {
  const { github, run } = setUp();
  const r = await run(["issue", "list", "--repo", "octo cat/hel?lo#x"]);
  expect([r.exitCode, r.error?.code]).toEqual([3, "NOT_FOUND"]);
  expect(github.apiCalls().map((sent) => sent.url)).toEqual([
    "https://api.github.com/repos/octo%20cat/hel%3Flo%23x/issues?state=open&per_page=30",
  ]);
});

test("issue list fails RATE_LIMITED on a 403 with x-ratelimit-remaining 0, as every call to GitHub does", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: 403, headers: { "x-ratelimit-remaining": "0" } });
  const r = await run(["issue", "list", "--repo", "octocat/hello"]);
  expect([r.exitCode, r.error?.code]).toEqual([4, "RATE_LIMITED"]);
});

test("issue list is a read List Command with an array output schema", async () => {
  const r = await cli.run(["issue", "list", "--schema"], {});
  expect(r.data).toMatchObject({ effect: "read", output: { type: "array" } });
});
