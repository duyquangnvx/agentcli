import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { authDir, cli, EPOCH_MS, fakeClock, PROD, scratch, storeTokens } from "./fixture.ts";
import {
  accessTokenOf,
  FEW_POLLS_INTERVAL_S,
  fakeProvider,
  type RawAnswer,
  userCodeOf,
} from "./provider.ts";
import { expectSignedOut, setUp as setUpStored } from "./stored.ts";

const LOGIN = ["auth", "login"];
const SLOW_DOWN_S = 5;

/** A scratch store, a fake clock and the fake provider in GitHub mode, which answers its OAuth errors with 200. */
const setUp = async (interval?: number) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock, { github: true, interval });
  const run = (argv: readonly string[] = LOGIN) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock: time.clock });
  return { home, time, provider, run };
};

test("login against a provider that answers its errors with 200 waits through authorization_pending and slow_down, then signs in", async () => {
  const { home, provider, run } = await setUp(FEW_POLLS_INTERVAL_S);
  await run();
  provider.answerPolls("authorization_pending", "slow_down");
  const pending = await run();
  expect([pending.exitCode, pending.data]).toMatchObject([0, { state: "pending" }]);
  expect(JSON.parse(await readFile(join(authDir(home), "device.json"), "utf8"))).toMatchObject({
    interval: FEW_POLLS_INTERVAL_S + SLOW_DOWN_S,
  });
  provider.approve();
  const r = await run();
  expect([r.exitCode, r.data]).toEqual([0, { state: "signed-in", server: PROD }]);
  expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toMatchObject({
    accessToken: accessTokenOf(1),
  });
});

test("access_denied answered with 200 fails LOGIN_DENIED and clears the flow", async () => {
  const { home, provider, run } = await setUp();
  await run();
  provider.answerPolls("access_denied");
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "LOGIN_DENIED"]);
  expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
});

test("expired_token answered with 200 starts a new flow and returns pending for it", async () => {
  const { provider, run } = await setUp();
  await run();
  provider.answerPolls("expired_token");
  const r = await run();
  expect([r.exitCode, r.data]).toMatchObject([0, { state: "pending", userCode: userCodeOf(2) }]);
});

test("invalid_grant answered with 200 to a refresh fails AUTH_REQUIRED and clears the set", async () => {
  const { home, provider, run } = await setUp();
  await storeTokens(home, {
    accessToken: "secret-access-old",
    refreshToken: "secret-refresh-old",
    expiresAt: EPOCH_MS - 1000,
    id: "set-1",
    afterRejection: false,
  });
  provider.answerRefreshes("invalid_grant");
  const r = await run(["api"]);
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(provider.refreshes()).toHaveLength(1);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
});

test("a 200 with an OAuth error no rule covers and no token fails AUTH_PROVIDER_INVALID with details.error only for a registered code", async () => {
  const { provider, run } = await setUp();
  await run();
  provider.answerPolls({ status: 200, body: '{"error":"invalid_scope"}' });
  expect((await run()).error).toMatchObject({
    code: "AUTH_PROVIDER_INVALID",
    details: { error: "invalid_scope" },
  });
  provider.answerPolls({ status: 200, body: '{"error":"secret-unregistered"}' });
  const r = await run();
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(r.error?.details).toBeUndefined();
  expect(r.stderr).not.toContain("secret-");
});

test("a 200 from the device authorization endpoint holding an error fails AUTH_PROVIDER_INVALID with details.error", async () => {
  const { home, provider, run } = await setUp();
  provider.answerDevice({ status: 200, body: '{"error":"invalid_client"}' });
  const r = await run();
  expect(r.error).toMatchObject({
    code: "AUTH_PROVIDER_INVALID",
    details: { error: "invalid_client" },
  });
  expect(existsSync(join(authDir(home), "device.json"))).toBe(false);
});

test("a 200 holding both a token and an error is read as the token answer", async () => {
  const { home, provider, run } = await setUp();
  await run();
  provider.answerPolls({
    status: 200,
    body: JSON.stringify({ access_token: "ghu_x", token_type: "bearer", error: "ignored" }),
  });
  expect((await run()).data).toEqual({ state: "signed-in", server: PROD });
  expect(JSON.parse(await readFile(join(authDir(home), "tokens.json"), "utf8"))).toMatchObject({
    accessToken: "ghu_x",
  });
});

const github200 = (error: string): RawAnswer => ({
  status: 200,
  body: JSON.stringify({ error, error_description: "secret-description" }),
});

test.each(["token_expired", "incorrect_device_code", "bad_verification_code"])(
  "%s, GitHub's code for a device code it no longer takes, starts a new flow as expired_token does",
  async (error) => {
    const { provider, run } = await setUp();
    await run();
    provider.answerPolls(github200(error));
    const r = await run();
    expect([r.exitCode, r.data]).toMatchObject([0, { state: "pending", userCode: userCodeOf(2) }]);
  },
);

test("bad_refresh_token, GitHub's code for a refresh token it no longer takes, on the refresh in create clears the set and fails AUTH_REQUIRED as invalid_grant does", async () => {
  const setup = await setUpStored(30_000);
  setup.provider.answerRefreshes(github200("bad_refresh_token"));
  await expectSignedOut(await setup.run(["api"]), setup);
});

test("bad_refresh_token on the refresh after rejected() clears the set and fails AUTH_REQUIRED", async () => {
  const setup = await setUpStored(3_600_000);
  setup.provider.revoke("secret-access-old");
  setup.provider.answerRefreshes(github200("bad_refresh_token"));
  const r = await setup.run(["api"]);
  expect(setup.provider.refreshes()).toHaveLength(1);
  await expectSignedOut(r, setup);
});

test("an aliased code with no rule where it came reports the registered code it stands for in details.error", async () => {
  const setup = await setUpStored(30_000);
  setup.provider.answerRefreshes(github200("token_expired"));
  const r = await setup.run(["api"]);
  expect(r.error).toMatchObject({
    code: "AUTH_PROVIDER_INVALID",
    details: { error: "expired_token" },
  });
});

const CLIENT_HINT =
  "Tell the Operator to check the CLI's OAuth client ID and that Device Flow is enabled on its app at the provider.";

test.each(["device_flow_disabled", "incorrect_client_credentials"])(
  "%s from the device authorization endpoint fails AUTH_PROVIDER_INVALID with a fixed hint to check the client ID and Device Flow",
  async (error) => {
    const { provider, run } = await setUp();
    provider.answerDevice(github200(error));
    const r = await run();
    expect([r.exitCode, r.error?.code, r.error?.hint]).toEqual([
      1,
      "AUTH_PROVIDER_INVALID",
      CLIENT_HINT,
    ]);
    expect(r.error?.details).toBeUndefined();
    expect(r.stderr).not.toContain("secret-description");
    expect(r.stderr).not.toContain(error);
  },
);

test("incorrect_client_credentials from a poll fails AUTH_PROVIDER_INVALID with the same hint", async () => {
  const { provider, run } = await setUp();
  await run();
  provider.answerPolls(github200("incorrect_client_credentials"));
  const r = await run();
  expect([r.error?.code, r.error?.hint]).toEqual(["AUTH_PROVIDER_INVALID", CLIENT_HINT]);
});

test("incorrect_client_credentials, GitHub's answer to a rotated refresh token, on the refresh in create clears the set and fails AUTH_REQUIRED", async () => {
  const setup = await setUpStored(30_000);
  setup.provider.answerRefreshes(github200("incorrect_client_credentials"));
  await expectSignedOut(await setup.run(["api"]), setup);
});

test("incorrect_client_credentials on the refresh after rejected() clears the set and fails AUTH_REQUIRED", async () => {
  const setup = await setUpStored(3_600_000);
  setup.provider.revoke("secret-access-old");
  setup.provider.answerRefreshes(github200("incorrect_client_credentials"));
  const r = await setup.run(["api"]);
  expect(setup.provider.refreshes()).toHaveLength(1);
  await expectSignedOut(r, setup);
});

test("in GitHub mode, a refresh with a refresh token already rotated away ends the sign-in with AUTH_REQUIRED", async () => {
  const setup = await setUpStored(30_000, { github: true });
  const stale = await readFile(join(authDir(setup.home), "tokens.json"), "utf8");
  expect((await setup.run(["api"])).data).toEqual({ ok: true });
  await writeFile(join(authDir(setup.home), "tokens.json"), stale);
  await expectSignedOut(await setup.run(["api"]), setup);
  expect(setup.provider.refreshes()).toHaveLength(2);
});
