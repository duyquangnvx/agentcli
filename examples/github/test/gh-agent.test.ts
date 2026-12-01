import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Clock } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { cli } from "../cli.ts";
import { GITHUB_APP_CLIENT_ID } from "../github.ts";
import {
  ACCESS_TOKEN_EXPIRES_S,
  accessTokenOf,
  DEVICE_CODE,
  DEVICE_CODE_EXPIRES_S,
  fakeGitHub,
  OCTOCAT,
  PERSONAL_ACCESS_TOKEN,
  refreshTokenOf,
  USER_CODE,
  VERIFICATION_URI,
} from "./fake-github.ts";

const EPOCH_MS = 1_800_000_000_000;
const MS_PER_S = 1000;

/** A clock whose sleeps pass at once. */
const fakeClock = () => {
  let now = EPOCH_MS;
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
  return { clock, pass: (ms: number) => (now += ms) };
};

// Every token value the fake GitHub hands out starts with one of these, as GitHub's do.
const TOKEN_PREFIXES = ["ghu_", "ghr_", "ghp_"];

/** Asserts that no call printed a token, the device code or text from GitHub's error answers. */
const expectNoSecrets = (printed: string) => {
  for (const secret of [...TOKEN_PREFIXES, DEVICE_CODE, "secret-"]) {
    expect(printed).not.toContain(secret);
  }
};

/** A scratch config folder that also keeps the refresh token, so no run reaches the OS credential store, a fake clock and the fake GitHub, with `run` calling gh-agent against them and checking that it printed no secret. */
const setUp = async () => {
  const home = await tempDir("gh-agent-");
  const time = fakeClock();
  const github = fakeGitHub();
  const run = async (argv: readonly string[], env: Readonly<Record<string, string>> = {}) => {
    const r = await cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, AGENTCLI_TOKEN_STORE: "file", ...env },
      fetch: github.fetch,
      clock: time.clock,
    });
    expectNoSecrets(r.stdout + r.stderr);
    return r;
  };
  const tokensFile = join(home, "gh-agent", "auth", "https_github.com", "tokens.json");
  return { time, github, run, tokensFile };
};

/** Signs in: the first login returns the code, and its next waits for the Operator's approval. */
const signIn = async ({ github, run }: Awaited<ReturnType<typeof setUp>>) => {
  await run(["auth", "login"]);
  github.approve();
  return run(["auth", "login"]);
};

test("login returns GitHub's code, then waits through authorization_pending and slow_down, sent with 200, until the Operator approves", async () => {
  const { time, github, run } = await setUp();
  const first = await run(["auth", "login"]);
  expect([first.exitCode, first.data]).toEqual([
    0,
    {
      state: "pending",
      userCode: USER_CODE,
      verificationUri: VERIFICATION_URI,
      expiresAt: new Date(EPOCH_MS + DEVICE_CODE_EXPIRES_S * MS_PER_S).toISOString(),
      server: "https://github.com",
      hint: "Run next in the same environment as this call.",
    },
  ]);
  expect(first.next).toEqual({ command: "gh-agent auth login" });

  github.answerPolls("authorization_pending", "slow_down");
  github.approve();
  const second = await run(["auth", "login"]);
  expect([second.exitCode, second.data]).toEqual([0, { state: "signed-in" }]);
  expect(github.polls().map((p) => p.body)).toEqual([
    {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: DEVICE_CODE,
      client_id: GITHUB_APP_CLIENT_ID,
    },
    expect.anything(),
    expect.anything(),
  ]);
  expect((await run(["auth", "status"])).data).toEqual({
    signedIn: true,
    server: "https://github.com",
    source: "store",
    expiresAt: new Date(time.clock.now() + ACCESS_TOKEN_EXPIRES_S * MS_PER_S).toISOString(),
  });
});

test("whoami calls GET /user with the access token and GitHub's headers, and returns login, id and name", async () => {
  const setup = await setUp();
  await signIn(setup);
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.data]).toEqual([0, OCTOCAT]);
  const [call] = setup.github.userCalls();
  expect(call?.headers.get("authorization")).toBe(`Bearer ${accessTokenOf(1)}`);
  expect(call?.headers.get("accept")).toBe("application/vnd.github+json");
  expect(call?.headers.get("x-github-api-version")).toBe("2022-11-28");
});

test("eight hours after sign-in, whoami refreshes the token first, and the next refresh sends the rotated refresh token", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.time.pass(ACCESS_TOKEN_EXPIRES_S * MS_PER_S);
  expect((await setup.run(["whoami"])).data).toEqual(OCTOCAT);
  setup.time.pass(ACCESS_TOKEN_EXPIRES_S * MS_PER_S);
  expect((await setup.run(["whoami"])).data).toEqual(OCTOCAT);
  expect(setup.github.refreshes().map((r) => r.body)).toEqual([
    {
      grant_type: "refresh_token",
      refresh_token: refreshTokenOf(1),
      client_id: GITHUB_APP_CLIENT_ID,
    },
    {
      grant_type: "refresh_token",
      refresh_token: refreshTokenOf(2),
      client_id: GITHUB_APP_CLIENT_ID,
    },
  ]);
  expect(setup.github.userCalls().map((call) => call.headers.get("authorization"))).toEqual([
    `Bearer ${accessTokenOf(2)}`,
    `Bearer ${accessTokenOf(3)}`,
  ]);
});

test("a token GitHub answers 401 to fails whoami TOKEN_REJECTED with a fresh token stored, so the re-run succeeds", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.revoke(accessTokenOf(1));
  const rejected = await setup.run(["whoami"]);
  expect([rejected.exitCode, rejected.error?.code]).toEqual([4, "TOKEN_REJECTED"]);
  expect((await setup.run(["whoami"])).data).toEqual(OCTOCAT);
});

test("logout clears the sign-in without a request, since GitHub has no revocation endpoint, and whoami then names login", async () => {
  const setup = await setUp();
  await signIn(setup);
  const sent = setup.github.requests.length;
  const r = await setup.run(["auth", "logout"]);
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(setup.github.requests).toHaveLength(sent);
  const after = await setup.run(["whoami"]);
  expect([after.exitCode, after.error?.code, after.error?.hint]).toEqual([
    5,
    "AUTH_REQUIRED",
    "Run: gh-agent auth login",
  ]);
});

test("with GITHUB_TOKEN set, whoami sends it without signing in", async () => {
  const { github, run } = await setUp();
  const r = await run(["whoami"], { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN });
  expect([r.exitCode, r.data]).toEqual([0, OCTOCAT]);
  expect(github.userCalls().map((call) => call.headers.get("authorization"))).toEqual([
    `Bearer ${PERSONAL_ACCESS_TOKEN}`,
  ]);
});

test("a refresh rotates both tokens: the old access token gets 401, and a refresh with the old refresh token ends the sign-in with AUTH_REQUIRED", async () => {
  const setup = await setUp();
  await signIn(setup);
  const beforeRotation = await readFile(setup.tokensFile, "utf8");
  setup.time.pass(ACCESS_TOKEN_EXPIRES_S * MS_PER_S);
  expect((await setup.run(["whoami"])).data).toEqual(OCTOCAT);

  const oldAccess = await setup.run(["whoami"], { GITHUB_TOKEN: accessTokenOf(1) });
  expect([oldAccess.exitCode, oldAccess.error?.code]).toEqual([5, "AUTH_REQUIRED"]);

  // A copy of the store from before the rotation, as a backup restored over it would leave.
  await writeFile(setup.tokensFile, beforeRotation);
  const r = await setup.run(["whoami"]);
  expect(setup.github.refreshes().at(-1)?.body.refresh_token).toBe(refreshTokenOf(1));
  expect([r.exitCode, r.error?.code, r.error?.hint]).toEqual([
    5,
    "AUTH_REQUIRED",
    "Run: gh-agent auth login",
  ]);
  expect((await setup.run(["auth", "status"])).data).toEqual({
    signedIn: false,
    server: "https://github.com",
  });
});

const RESET_EPOCH_S = 1_800_003_600;
const rateLimited = (status: number) => ({
  status,
  headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(RESET_EPOCH_S) },
});

test("a 403 with x-ratelimit-remaining 0 is a rate limit: retryable, exit 4, retrying after x-ratelimit-reset", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser(rateLimited(403));
  const r = await setup.run(["whoami"]);
  const retryAt = new Date(RESET_EPOCH_S * MS_PER_S).toISOString();
  expect([r.exitCode, r.error?.retryable, r.error?.details]).toEqual([4, true, { retryAt }]);
  expect(r.error?.hint).toBe(`Re-run the same command after ${retryAt}.`);
});

test.each([429, 503])(
  "a %i fails UNAVAILABLE, retryable, exit 4, retrying after its Retry-After",
  async (status) => {
    const setup = await setUp();
    await signIn(setup);
    setup.github.answerUser({
      status,
      headers: { "retry-after": "Thu, 01 Jan 2032 00:00:00 GMT" },
    });
    const r = await setup.run(["whoami"]);
    expect([r.exitCode, r.error?.code, r.error?.retryable, r.error?.details]).toEqual([
      4,
      "UNAVAILABLE",
      true,
      { retryAt: "2032-01-01T00:00:00.000Z" },
    ]);
  },
);

test("any other 403 fails FORBIDDEN, exit 5", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser({ status: 403, headers: { "x-ratelimit-remaining": "4999" } });
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.error?.code]).toEqual([5, "FORBIDDEN"]);
});

test("a 404 fails NOT_FOUND, exit 3, naming the request", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser({ status: 404, headers: {} });
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    3,
    "NOT_FOUND",
    "GitHub answered GET /user with 404.",
  ]);
});

test.each([409, 422])("a %i fails REJECTED, exit 1", async (status) => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser({ status, headers: {} });
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "REJECTED"]);
});

test("a 500 to a GET fails UNAVAILABLE, retryable, exit 4", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser({ status: 500, headers: {} });
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.error?.code, r.error?.retryable]).toEqual([4, "UNAVAILABLE", true]);
});

test("a 200 whose body is not JSON fails INVALID, exit 1", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser({ status: 200, headers: {}, body: "<html>secret-page</html>" });
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    1,
    "INVALID",
    "GitHub answered GET /user with 200 and a body that is not JSON; expected JSON matching the command's output.",
  ]);
});

test("a 200 whose JSON the output schema rejects fails INVALID, exit 1", async () => {
  const setup = await setUp();
  await signIn(setup);
  setup.github.answerUser({ status: 200, headers: {}, body: JSON.stringify({ login: 1 }) });
  const r = await setup.run(["whoami"]);
  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    1,
    "INVALID",
    "GitHub answered GET /user with 200 and JSON that does not match the command's output at login; expected JSON matching it.",
  ]);
});

test("whoami's schema publishes the GitHub API's Error Codes with their exit codes", async () => {
  const { run } = await setUp();
  const r = await run(["whoami", "--schema"]);
  const { errors } = z
    .object({ errors: z.record(z.string(), z.object({ exitCode: z.number() })) })
    .parse(r.data);
  const exitCodes = Object.fromEntries(
    ["FORBIDDEN", "NOT_FOUND", "REJECTED", "RATE_LIMITED", "INVALID"].map((code) => [
      code,
      errors[code]?.exitCode,
    ]),
  );
  expect(exitCodes).toEqual({
    FORBIDDEN: 5,
    NOT_FOUND: 3,
    REJECTED: 1,
    RATE_LIMITED: 4,
    INVALID: 1,
  });
});
