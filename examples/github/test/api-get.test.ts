import { expect, test } from "vitest";

import { cli } from "../src/cli.ts";
import { fakeGitHub, OCTOCAT, PERSONAL_ACCESS_TOKEN } from "./fake-github.ts";
import { NOT_PATHS, OFF_ORIGIN_PATHS } from "./off-origin.ts";

const OK = 200;

const setUp = () => {
  const github = fakeGitHub();
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN }, fetch: github.fetch });
  return { github, run };
};

test("api get returns an object body as GitHub sent it", async () => {
  const { run } = setUp();
  const r = await run(["api", "get", "/user"]);
  expect([r.exitCode, r.data]).toEqual([
    0,
    { ...OCTOCAT, node_id: "MDQ6VXNlcjU4MzIzMQ==", type: "User" },
  ]);
});

test("api get sends each --query pair to GitHub, so the caller pages with GitHub's own per_page and page", async () => {
  const { github, run } = setUp();
  const issues = [{ number: 101, title: "Second page" }];
  github.answerApi({ status: OK, body: JSON.stringify(issues) });
  const r = await run([
    "api",
    "get",
    "/repos/octocat/hello/issues",
    "--query",
    "state=open",
    "--query",
    "per_page=100",
    "--query",
    "page=2",
  ]);
  expect([r.exitCode, r.data]).toEqual([0, issues]);
  expect(github.requests.map((sent) => sent.url)).toEqual([
    "https://api.github.com/repos/octocat/hello/issues?state=open&per_page=100&page=2",
  ]);
});

test.each([...NOT_PATHS, ...OFF_ORIGIN_PATHS])(
  "api get fails %j as a Usage Error before sending anything, so the token never leaves GitHub's API",
  async (path) => {
    const { github, run } = setUp();
    const r = await run(["api", "get", path]);
    expect([r.exitCode, r.error?.code]).toEqual([2, "INVALID_INPUT"]);
    expect(github.requests).toEqual([]);
  },
);

test("api get fails a path GitHub has nothing at with the client's NOT_FOUND", async () => {
  const { run } = setUp();
  const r = await run(["api", "get", "/repos/octocat/missing"]);
  expect([r.exitCode, r.error?.code]).toEqual([3, "NOT_FOUND"]);
});

test("api get fails a --query item that is not key=value as a Usage Error before sending anything", async () => {
  const { github, run } = setUp();
  const r = await run(["api", "get", "/user", "--query", "state"]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "INVALID_INPUT"]);
  expect(github.requests).toEqual([]);
});

test("api get declares its Effect as read", async () => {
  const r = await cli.run(["api", "get", "--schema"], {});
  expect(r.data).toMatchObject({ effect: "read" });
});

test("api get takes a query value whole, commas included", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: OK, body: JSON.stringify({ total_count: 0, items: [] }) });
  const r = await run(["api", "get", "/search/issues", "--query", "q=repo:octocat/hello,is:open"]);
  expect([r.exitCode, r.data]).toEqual([0, { total_count: 0, items: [] }]);
  expect(github.requests.map((sent) => new URL(sent.url).searchParams.get("q"))).toEqual([
    "repo:octocat/hello,is:open",
  ]);
});

test("a path without a leading / is told what a path must be, as a path off GitHub's API is", async () => {
  const { run } = setUp();
  const [bare, offOrigin] = await Promise.all([
    run(["api", "get", "repos/octocat/hello"]),
    run(["api", "get", "//evil.example/user"]),
  ]);
  expect(bare.error?.message).toBe(
    "Invalid input: --path: must be a path on https://api.github.com, starting with a single /.",
  );
  expect(bare.error?.message).toBe(offOrigin.error?.message);
});
