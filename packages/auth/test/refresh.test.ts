import { expect, test } from "vitest";
import { EPOCH_MS } from "./fixture.ts";
import { REFRESH_GRANT, refreshedAccessOf, refreshedRefreshOf } from "./provider.ts";
import { expectSignedOut, HOUR_MS, runTwice, setUp } from "./stored.ts";

test("a Token Set within the margin of expiry is refreshed in create, and a refresh_token in the answer replaces the stored one", async () => {
  const { provider, run, tokens } = await setUp(30_000);
  const r = await run(["api"]);
  expect([r.exitCode, r.data]).toEqual([0, { ok: true }]);
  expect(provider.refreshes().map((each) => each.body)).toEqual([
    { grant_type: REFRESH_GRANT, refresh_token: "secret-refresh-old", client_id: "acme-cli" },
  ]);
  expect(provider.apiCalls().map((each) => each.bearer)).toEqual([refreshedAccessOf(1)]);
  expect(await tokens()).toEqual({
    accessToken: refreshedAccessOf(1),
    refreshToken: refreshedRefreshOf(1),
    expiresAt: EPOCH_MS + HOUR_MS,
    afterRejection: false,
  });
  expect(r.stdout + r.stderr).not.toContain("secret-");
});

test("a refresh answer without refresh_token keeps the stored one", async () => {
  const { provider, run, tokens } = await setUp(30_000, { rotate: false });
  await run(["api"]);
  expect(provider.refreshes()).toHaveLength(1);
  expect(await tokens()).toEqual({
    accessToken: refreshedAccessOf(1),
    refreshToken: "secret-refresh-old",
    expiresAt: EPOCH_MS + HOUR_MS,
    afterRejection: false,
  });
});

test("a Token Set further than the margin from expiry is used without a refresh", async () => {
  const { provider, run } = await setUp(61_000);
  expect((await run(["api"])).data).toEqual({ ok: true });
  expect(provider.refreshes()).toEqual([]);
  expect(provider.apiCalls().map((each) => each.bearer)).toEqual(["secret-access-old"]);
});

test("ctx.auth.token() in run refreshes again once the fake clock passes the margin", async () => {
  const { provider, run, tokens } = await setUp(30_000);
  const r = await run(["api", "--wait-s", "3550"]);
  expect([r.exitCode, r.data]).toEqual([0, { ok: true }]);
  expect(provider.refreshes().map((each) => [each.body.refresh_token, each.at])).toEqual([
    ["secret-refresh-old", EPOCH_MS],
    [refreshedRefreshOf(1), EPOCH_MS + 3_550_000],
  ]);
  expect(provider.apiCalls().map((each) => each.bearer)).toEqual([refreshedAccessOf(2)]);
  expect(await tokens()).toMatchObject({ accessToken: refreshedAccessOf(2) });
});

test("ctx.auth.token() in run does not refresh before the margin", async () => {
  const { provider, run } = await setUp(HOUR_MS);
  await run(["api", "--wait-s", "3530"]);
  expect(provider.refreshes()).toEqual([]);
});

test("two concurrent calls with an expired set send one refresh request, and both send its token", async () => {
  const setup = await setUp(-1000);
  const both = await runTwice(setup, ["api"]);
  expect(both.map((r) => [r.exitCode, r.data])).toEqual([
    [0, { ok: true }],
    [0, { ok: true }],
  ]);
  expect(setup.provider.refreshes()).toHaveLength(1);
  expect(setup.provider.apiCalls().map((each) => each.bearer)).toEqual([
    refreshedAccessOf(1),
    refreshedAccessOf(1),
  ]);
});

test("two concurrent calls whose cached access token passes the margin in run send one refresh request", async () => {
  const setup = await setUp(120_000);
  const both = await runTwice(setup, ["api", "--wait-s", "90"]);
  expect(both.map((r) => r.exitCode)).toEqual([0, 0]);
  expect(setup.provider.refreshes()).toHaveLength(1);
  expect(setup.provider.apiCalls().map((each) => each.bearer)).toEqual([
    refreshedAccessOf(1),
    refreshedAccessOf(1),
  ]);
});

test("a refresh during a dry run succeeds, and the command's plan still cannot POST", async () => {
  const { provider, run, tokens } = await setUp(30_000);
  const dry = await run(["update", "--dry-run"]);
  expect(dry.exitCode).toBe(0);
  expect(provider.refreshes()).toHaveLength(1);
  expect(provider.apiCalls().map((each) => [each.method, each.bearer])).toEqual([
    ["GET", refreshedAccessOf(1)],
  ]);
  expect(await tokens()).toMatchObject({ accessToken: refreshedAccessOf(1) });

  const posting = await run(["update", "--dry-run", "--post-in-plan"]);
  expect(posting.error?.code).toBe("UNSAFE_METHOD_IN_PLAN");
  expect(provider.apiCalls().map((each) => each.method)).toEqual(["GET"]);
});

test("ctx.auth.token() in plan past the margin sends the token it has, since plan may only read; apply then refreshes it", async () => {
  const { provider, run } = await setUp(120_000);
  const dry = await run(["update", "--dry-run", "--plan-wait-s", "90"]);
  expect(dry.exitCode).toBe(0);
  expect(provider.refreshes()).toEqual([]);
  expect(provider.apiCalls().map((each) => each.bearer)).toEqual(["secret-access-old"]);

  const { provider: later, run: runLater } = await setUp(120_000);
  const r = await runLater(["update", "--wait-s", "90"]);
  expect([r.exitCode, r.data]).toEqual([0, { ok: true }]);
  expect(later.refreshes()).toHaveLength(1);
  expect(later.apiCalls().map((each) => [each.method, each.bearer])).toEqual([
    ["GET", "secret-access-old"],
    ["POST", refreshedAccessOf(1)],
  ]);
});

test("invalid_grant on refresh fails AUTH_REQUIRED with a hint running login, and the next login starts a new flow", async () => {
  const setup = await setUp(30_000);
  setup.provider.answerRefreshes("invalid_grant");
  await expectSignedOut(await setup.run(["api"]), setup);
});

test("an expired set with no refresh token fails AUTH_REQUIRED the same way, without a request", async () => {
  const setup = await setUp(-1000, { refreshToken: false });
  const r = await setup.run(["api"]);
  expect(setup.provider.requests).toEqual([]);
  await expectSignedOut(r, setup);
});

test("a set within the margin with no refresh token is still sent until it expires", async () => {
  const { provider, run } = await setUp(30_000, { refreshToken: false });
  expect((await run(["api"])).data).toEqual({ ok: true });
  expect(provider.apiCalls().map((each) => each.bearer)).toEqual(["secret-access-old"]);
});

test.each([
  ["a connection that cannot be opened", "unreachable"],
  ["a 503", { status: 503, body: "busy" }],
  ["a 429", { status: 429, body: "slow down" }],
] as const)(
  "%s on refresh fails UNAVAILABLE, retryable, and keeps the set",
  async (_kind, answer) => {
    const { provider, run, tokens, stored } = await setUp(30_000);
    provider.answerRefreshes(answer);
    const r = await run(["api"]);
    expect([r.exitCode, r.error?.code]).toEqual([4, "UNAVAILABLE"]);
    expect(await tokens()).toEqual(stored);
    expect(r.stdout + r.stderr).not.toContain("secret-");
    expect((await run(["api"])).data).toEqual({ ok: true });
  },
);

test("another 5xx on refresh fails UNANSWERED, as ctx.fetch fails a POST, and keeps the set", async () => {
  const { provider, run, tokens, stored } = await setUp(30_000);
  provider.answerRefreshes({ status: 500, body: "oops" });
  const r = await run(["api"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "UNANSWERED"]);
  expect(await tokens()).toEqual(stored);
  expect((await run(["api"])).data).toEqual({ ok: true });
});

test("a refresh whose answer is lost after the provider rotated the token keeps the set, and the re-run ends at AUTH_REQUIRED", async () => {
  const setup = await setUp(30_000);
  setup.provider.answerRefreshes("lost");
  const r = await setup.run(["api"]);
  expect(r.error?.code).toBe("UNANSWERED");
  expect(await setup.tokens()).toEqual(setup.stored);
  await expectSignedOut(await setup.run(["api"]), setup);
});

test.each([
  ["not JSON", { status: 200, body: "<html>secret-leak</html>" }],
  ["of the wrong shape", { status: 200, body: '{"token":"secret-leak"}' }],
  ["not Bearer", { status: 200, body: '{"access_token":"secret-leak","token_type":"DPoP"}' }],
  [
    "an expires_in out of range",
    {
      status: 200,
      body: '{"access_token":"secret-leak","token_type":"Bearer","expires_in":1e308}',
    },
  ],
  ["an unregistered error", { status: 400, body: '{"error":"secret-leak"}' }],
] as const)(
  "a refresh answer %s fails AUTH_PROVIDER_INVALID without details, keeping the set and none of the answer",
  async (_kind, answer) => {
    const { provider, run, tokens, stored } = await setUp(30_000);
    provider.answerRefreshes(answer);
    const r = await run(["api"]);
    expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
    expect(r.error?.details).toBeUndefined();
    expect(r.stdout + r.stderr).not.toContain("secret-");
    expect(await tokens()).toEqual(stored);
  },
);

test("a registered OAuth error with no refresh rule, such as invalid_client, fails AUTH_PROVIDER_INVALID with details.error and keeps the set", async () => {
  const { provider, run, tokens, stored } = await setUp(30_000);
  provider.answerRefreshes({ status: 401, body: '{"error":"invalid_client"}' });
  const r = await run(["api"]);
  expect(r.error).toMatchObject({
    code: "AUTH_PROVIDER_INVALID",
    details: { error: "invalid_client" },
  });
  expect(await tokens()).toEqual(stored);
});

test("a refresh answer without expires_in stores a set without expiresAt", async () => {
  const { run, tokens } = await setUp(30_000, { tokenExpiresIn: null });
  await run(["api"]);
  expect(await tokens()).toEqual({
    accessToken: refreshedAccessOf(1),
    refreshToken: refreshedRefreshOf(1),
    afterRejection: false,
  });
});
