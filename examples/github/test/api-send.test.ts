import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { cli } from "../cli.ts";
import { fakeGitHub, PERSONAL_ACCESS_TOKEN } from "./fake-github.ts";
import { NOT_PATHS, OFF_ORIGIN_PATHS } from "./off-origin.ts";

const OK = 200;
const CREATED = 201;
const NO_CONTENT = 204;

const setUp = () => {
  const github = fakeGitHub();
  const run = (argv: readonly string[], options: { readonly stdin?: string } = {}) =>
    cli.run(argv, {
      env: { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN },
      fetch: github.fetch,
      ...options,
    });
  return { github, run };
};

test("api post sends the inline JSON body to the path and returns GitHub's answer", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: CREATED, body: '{"number":7,"title":"x"}' });
  const r = await run(["api", "post", "/repos/octocat/hello/issues", "--data", '{"title":"x"}']);
  expect([r.exitCode, r.data]).toEqual([0, { number: 7, title: "x" }]);
  const [sent] = github.apiCalls();
  expect([sent?.method, sent?.url, sent?.text]).toEqual([
    "POST",
    "https://api.github.com/repos/octocat/hello/issues",
    '{"title":"x"}',
  ]);
});

test("a write GitHub answers with an empty body, such as a 204, returns null", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: NO_CONTENT });
  const r = await run(["api", "put", "/user/starred/octocat/hello", "--data", "{}"]);
  expect([r.exitCode, r.data]).toEqual([0, null]);
});

test("--input @file and --input - give the body as data, and the method follows the command", async () => {
  const { github, run } = setUp();
  const file = join(await tempDir("gh-agent-api-"), "body.json");
  await writeFile(file, JSON.stringify({ data: { title: "from a file" } }));
  github.answerApi({ status: OK, body: "{}" }, { status: OK, body: "{}" });
  const fromFile = await run([
    "api",
    "patch",
    "/repos/octocat/hello/issues/7",
    "--input",
    `@${file}`,
  ]);
  const fromStdin = await run(["api", "post", "/repos/octocat/hello/issues", "--input", "-"], {
    stdin: '{"data":["a","b"]}',
  });
  expect([fromFile.exitCode, fromStdin.exitCode]).toEqual([0, 0]);
  expect(github.apiCalls().map((r) => [r.method, r.text])).toEqual([
    ["PATCH", '{"title":"from a file"}'],
    ["POST", '["a","b"]'],
  ]);
});

test("--data that is not a JSON object or array is a Usage Error, and nothing is sent", async () => {
  const { github, run } = setUp();
  for (const data of ["{title:x}", "plain text", "7", '"quoted"', "null"]) {
    const r = await run(["api", "post", "/repos/octocat/hello/issues", "--data", data]);
    expect([r.exitCode, r.error?.code]).toEqual([2, "INVALID_INPUT"]);
  }
  expect(github.requests).toEqual([]);
});

test("a path that does not start with / or leaves api.github.com is a Usage Error, and nothing is sent", async () => {
  const { github, run } = setUp();
  for (const path of [...NOT_PATHS, ...OFF_ORIGIN_PATHS]) {
    const posted = await run(["api", "post", path, "--data", "{}"]);
    const deleted = await run(["api", "delete", path, "--confirm", path]);
    expect([posted.exitCode, posted.error?.code, deleted.exitCode, deleted.error?.code]).toEqual([
      2,
      "INVALID_INPUT",
      2,
      "INVALID_INPUT",
    ]);
  }
  expect(github.requests).toEqual([]);
});

test("--dry-run on each command reports the method, path and body and sends nothing", async () => {
  const { github, run } = setUp();
  const path = "/repos/octocat/hello/issues/7";
  const writes = await Promise.all(
    ["post", "patch", "put"].map((method) =>
      run(["api", method, path, "--data", '{"state":"closed"}', "--dry-run"]),
    ),
  );
  expect(writes.map((r) => [r.exitCode, r.data])).toEqual(
    ["POST", "PATCH", "PUT"].map((method) => [0, { method, path, body: { state: "closed" } }]),
  );
  expect(writes[0]?.dryRun).toEqual({
    command: `gh-agent api post ${path} --data '{"state":"closed"}'`,
  });
  const deleted = await run(["api", "delete", path, "--dry-run"]);
  expect([deleted.exitCode, deleted.data]).toEqual([0, { method: "DELETE", path }]);
  expect(github.requests).toEqual([]);
});

test("signed out, a Dry Run fails AUTH_REQUIRED as the call would, hands back no call and sends nothing", async () => {
  const github = fakeGitHub();
  const home = await tempDir("gh-agent-signed-out-");
  const path = "/repos/octocat/hello/issues";
  for (const argv of [
    ["api", "post", path, "--data", '{"title":"x"}', "--dry-run"],
    ["api", "delete", "/repos/octocat/hello", "--dry-run"],
  ]) {
    const r = await cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, AGENTCLI_TOKEN_STORE: "file" },
      fetch: github.fetch,
    });
    expect([r.exitCode, r.error?.code, r.error?.hint, r.dryRun]).toEqual([
      5,
      "AUTH_REQUIRED",
      "Run: gh-agent auth login",
      undefined,
    ]);
  }
  expect(github.requests).toEqual([]);
});

test("api delete runs only when --confirm repeats its path; the Dry Run hands back that call", async () => {
  const { github, run } = setUp();
  const path = "/repos/octocat/hello/labels/bug";
  const bare = await run(["api", "delete", path]);
  const other = await run([
    "api",
    "delete",
    path,
    "--confirm",
    "/repos/octocat/hello/labels/wontfix",
  ]);
  expect([bare.error?.code, other.error?.code]).toEqual([
    "CONFIRMATION_REQUIRED",
    "CONFIRMATION_MISMATCH",
  ]);
  expect(github.requests).toEqual([]);
  const preview = await run(["api", "delete", path, "--dry-run"]);
  expect(preview.dryRun).toEqual({ command: `gh-agent api delete ${path} --confirm ${path}` });
  github.answerApi({ status: NO_CONTENT });
  const confirmed = await run(["api", "delete", path, "--confirm", path]);
  expect([confirmed.exitCode, confirmed.data]).toEqual([0, null]);
  expect(github.apiCalls().map((r) => [r.method, r.url, r.text])).toEqual([
    ["DELETE", `https://api.github.com${path}`, undefined],
  ]);
});

test("api post, patch and put name the path as their Target, as api delete does", async () => {
  const schemas = await Promise.all(
    ["post", "patch", "put", "delete"].map((method) => cli.run(["api", method, "--schema"], {})),
  );
  expect(schemas.map((r) => r.data)).toMatchObject([
    { effect: "write", target: "path" },
    { effect: "write", target: "path" },
    { effect: "write", target: "path" },
    { effect: "destructive", target: "path" },
  ]);
});

test("a write without --data sends no body, as a PUT GitHub takes bare does", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: NO_CONTENT });
  const r = await run(["api", "put", "/user/starred/octocat/hello"]);
  expect([r.exitCode, r.data]).toEqual([0, null]);
  const [sent] = github.apiCalls();
  expect([sent?.method, sent?.text, sent?.headers.get("content-type")]).toEqual([
    "PUT",
    undefined,
    null,
  ]);
  const preview = await run(["api", "put", "/user/starred/octocat/hello", "--dry-run"]);
  expect(preview.data).toEqual({ method: "PUT", path: "/user/starred/octocat/hello" });
});

test.each([
  [400, 2, "REJECTED"],
  [422, 2, "REJECTED"],
  [409, 1, "CONFLICT"],
])(
  "GitHub refusing a write with %i fails exit %i, %s, as a GET does",
  async (status, exitCode, code) => {
    const { github, run } = setUp();
    github.answerApi({ status, body: '{"message":"Problems parsing JSON"}' });
    const r = await run(["api", "post", "/repos/octocat/hello/issues", "--data", "{}"]);
    expect([r.exitCode, r.error?.code]).toEqual([exitCode, code]);
  },
);

test("a write GitHub refuses for a spent rate limit fails RATE_LIMITED, exit 4, as a GET does", async () => {
  const { github, run } = setUp();
  github.answerApi(
    { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800003600" } },
    { status: 403 },
  );
  const spent = await run(["api", "post", "/repos/octocat/hello/issues", "--data", "{}"]);
  const forbidden = await run(["api", "post", "/repos/octocat/hello/issues", "--data", "{}"]);
  expect([spent.exitCode, spent.error?.code, spent.error?.details, forbidden.error?.code]).toEqual([
    4,
    "RATE_LIMITED",
    { retryAt: "2027-01-15T09:00:00.000Z" },
    "FORBIDDEN",
  ]);
});

test("a status the client does not map fails INVALID, saying it expected a 2xx", async () => {
  const { github, run } = setUp();
  github.answerApi({ status: 302, headers: { location: "https://api.github.com/x" } });
  const r = await run(["api", "post", "/repos/octocat/hello/issues", "--data", "{}"]);
  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    1,
    "INVALID",
    "GitHub answered POST /repos/octocat/hello/issues with 302; expected a 2xx status.",
  ]);
});
