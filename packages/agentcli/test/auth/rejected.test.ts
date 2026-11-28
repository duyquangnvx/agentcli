import { rm } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { urlOf } from "../fetch-input.ts";
import { authDir, cli, EPOCH_MS, PROD, PROD_ENDPOINTS, storeTokens } from "./fixture.ts";
import { API_URL, REFRESH_GRANT, refreshedAccessOf, refreshedRefreshOf } from "./provider.ts";
import { expectSignedOut, HOUR_MS, runTwice, setUp } from "./stored.ts";

test("a command throwing ctx.auth.rejected() on a 401 fails TOKEN_REJECTED, retryable, and its re-run succeeds with the refreshed token", async () => {
  const { provider, run, tokens } = await setUp(HOUR_MS);
  provider.revoke("secret-access-old");
  const r = await run(["api"]);
  expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_REJECTED"]);
  expect(r.stdout + r.stderr).not.toContain("secret-");
  expect(provider.refreshes().map((each) => each.body)).toEqual([
    { grant_type: REFRESH_GRANT, refresh_token: "secret-refresh-old", client_id: "acme-cli" },
  ]);
  expect(await tokens()).toEqual({
    accessToken: refreshedAccessOf(1),
    refreshToken: refreshedRefreshOf(1),
    expiresAt: EPOCH_MS + HOUR_MS,
    issuedAt: EPOCH_MS,
    id: expect.any(String),
    afterRejection: true,
    server: PROD,
    data: PROD_ENDPOINTS,
  });

  const again = await run(["api"]);
  expect([again.exitCode, again.data]).toEqual([0, { ok: true }]);
  expect(provider.apiCalls().map((each) => each.bearer)).toEqual([
    "secret-access-old",
    refreshedAccessOf(1),
  ]);
  expect(provider.refreshes()).toHaveLength(1);
});

test("a second 401 on that refreshed token fails AUTH_REQUIRED and clears the set, so that login starts a new flow", async () => {
  const setup = await setUp(HOUR_MS);
  setup.provider.revoke("secret-access-old");
  setup.provider.revoke(refreshedAccessOf(1));
  expect((await setup.run(["api"])).error?.code).toBe("TOKEN_REJECTED");
  await expectSignedOut(await setup.run(["api"]), setup);
  expect(setup.provider.refreshes()).toHaveLength(1);
});

test("a rejected token that another call has already replaced fails TOKEN_REJECTED without a refresh, leaving that call's set", async () => {
  const { home, time, provider, tokens } = await setUp(HOUR_MS);
  provider.revoke("secret-access-old");
  const replaced = {
    id: "set-other",
    accessToken: "secret-access-other",
    refreshToken: "secret-refresh-other",
    expiresAt: EPOCH_MS + HOUR_MS,
    afterRejection: false,
    server: PROD,
    data: PROD_ENDPOINTS,
  };
  // Another call refreshes the set while this one's request is with the API.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (urlOf(input) === API_URL) await storeTokens(home, replaced);
    return provider.fetch(input, init);
  };
  const r = await cli.run(["api"], { env: { XDG_CONFIG_HOME: home }, fetch, clock: time.clock });
  expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_REJECTED"]);
  expect(provider.refreshes()).toEqual([]);
  expect(await tokens()).toEqual(replaced);
});

test("two concurrent calls rejected with the same token send one refresh request, and both fail TOKEN_REJECTED", async () => {
  const setup = await setUp(HOUR_MS);
  setup.provider.revoke("secret-access-old");
  const both = await runTwice(setup, ["api"]);
  expect(both.map((r) => [r.exitCode, r.error?.code])).toEqual([
    [4, "TOKEN_REJECTED"],
    [4, "TOKEN_REJECTED"],
  ]);
  expect(setup.provider.refreshes()).toHaveLength(1);
  expect(await setup.tokens()).toMatchObject({
    accessToken: refreshedAccessOf(1),
    afterRejection: true,
    server: PROD,
    data: PROD_ENDPOINTS,
  });
});

test("a 401 on a set without a refresh token fails AUTH_REQUIRED and clears the set", async () => {
  const setup = await setUp(HOUR_MS, { refreshToken: false });
  setup.provider.revoke("secret-access-old");
  const r = await setup.run(["api"]);
  expect(setup.provider.refreshes()).toEqual([]);
  await expectSignedOut(r, setup);
});

test("invalid_grant on the refresh after a 401 fails AUTH_REQUIRED and clears the set", async () => {
  const setup = await setUp(HOUR_MS);
  setup.provider.revoke("secret-access-old");
  setup.provider.answerRefreshes("invalid_grant");
  await expectSignedOut(await setup.run(["api"]), setup);
});

test("a 503 on the refresh after a 401 fails UNAVAILABLE and keeps the set", async () => {
  const { provider, run, tokens, stored } = await setUp(HOUR_MS);
  provider.revoke("secret-access-old");
  provider.answerRefreshes({ status: 503, body: "busy" });
  expect((await run(["api"])).error?.code).toBe("UNAVAILABLE");
  expect(await tokens()).toEqual(stored);
});

test("a refresh from create after a rejection stores afterRejection: false, so a later 401 refreshes again", async () => {
  const { provider, time, run, tokens } = await setUp(HOUR_MS);
  provider.revoke("secret-access-old");
  expect((await run(["api"])).error?.code).toBe("TOKEN_REJECTED");
  time.pass(HOUR_MS);
  expect((await run(["api"])).data).toEqual({ ok: true });
  expect(await tokens()).toMatchObject({
    accessToken: refreshedAccessOf(2),
    afterRejection: false,
    server: PROD,
    data: PROD_ENDPOINTS,
  });
  provider.revoke(refreshedAccessOf(2));
  expect((await run(["api"])).error?.code).toBe("TOKEN_REJECTED");
  expect(provider.refreshes()).toHaveLength(3);
});

test("a 401 after another call signed out fails AUTH_REQUIRED with a hint running login, without a refresh", async () => {
  const { home, time, provider } = await setUp(HOUR_MS);
  provider.revoke("secret-access-old");
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (urlOf(input) === API_URL) await rm(join(authDir(home), "tokens.json"));
    return provider.fetch(input, init);
  };
  const r = await cli.run(["api"], { env: { XDG_CONFIG_HOME: home }, fetch, clock: time.clock });
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toContain("Run: acme auth login");
  expect(provider.refreshes()).toEqual([]);
});

test("with short-lived tokens, an API that rejects every token ends at AUTH_REQUIRED by the second rejection", async () => {
  const setup = await setUp(10_000, { tokenExpiresIn: 30 });
  setup.provider.rejectAll();
  expect((await setup.run(["api"])).error?.code).toBe("TOKEN_REJECTED");
  await expectSignedOut(await setup.run(["api"]), setup);
});

test("two requests of one call rejected with the same token refresh once, and the second rejected() leaves the new set", async () => {
  const { provider, run, tokens } = await setUp(HOUR_MS);
  provider.revoke("secret-access-old");
  const r = await run(["twice"]);
  expect(r.data).toEqual({ codes: ["TOKEN_REJECTED", "TOKEN_REJECTED"] });
  expect(provider.refreshes()).toHaveLength(1);
  expect(await tokens()).toMatchObject({ accessToken: refreshedAccessOf(1), afterRejection: true });
});

test("rejected() given a token that token() did not return in this call fails INTERNAL and leaves the store", async () => {
  const { provider, run, tokens, stored } = await setUp(HOUR_MS);
  const r = await run(["token", "--reject", "--reject-token", "made-up"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "INTERNAL"]);
  expect(provider.refreshes()).toEqual([]);
  expect(await tokens()).toEqual(stored);
});
