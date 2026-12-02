import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  accountsCredentialsCli,
  SERVER_ITEM,
  SERVICE,
  setUpCredentials,
} from "./credentials-fixture.ts";
import { authDir, PROD, storeTokens } from "./fixture.ts";
import {
  accessTokenOf,
  refreshedAccessOf,
  refreshedRefreshOf,
  refreshTokenOf,
  userCodeOf,
} from "./provider.ts";

const HOUR_MS = 3_600_000;
const WITHIN_REFRESH_MARGIN_MS = 30_000;
const UNREACHABLE = "no Secret Service on the session bus";

test("login keeps the refresh token in the credential store and the rest of the Token Set in tokens.json", async () => {
  const { credentials, signIn, tokensIn } = await setUpCredentials();
  const done = await signIn();
  expect(done.data).toEqual({ state: "signed-in", server: PROD });
  expect(credentials.secretOf(SERVER_ITEM)).toBe(refreshTokenOf(1));
  const tokens = await tokensIn();
  expect(tokens).toMatchObject({ accessToken: accessTokenOf(1) });
  expect(JSON.stringify(tokens)).not.toContain(refreshTokenOf(1));
});

test("a call whose token is fresh never reaches the credential store, and neither does status", async () => {
  const { credentials, run, signIn } = await setUpCredentials();
  await signIn();
  credentials.operations.length = 0;
  expect((await run(["api"])).data).toEqual({ token: accessTokenOf(1) });
  expect((await run(["auth", "status"])).data).toMatchObject({ signedIn: true });
  expect(credentials.operations).toEqual([]);
});

test("a refresh sends the refresh token the credential store holds, and the rotated one replaces it there", async () => {
  const { credentials, provider, run, signIn, time, tokensIn } = await setUpCredentials();
  await signIn();
  time.pass(HOUR_MS);
  expect((await run(["api"])).data).toEqual({ token: refreshedAccessOf(1) });
  expect(provider.refreshes().map((r) => r.body.refresh_token)).toEqual([refreshTokenOf(1)]);
  expect(credentials.secretOf(SERVER_ITEM)).toBe(refreshedRefreshOf(1));
  expect(JSON.stringify(await tokensIn())).not.toContain("secret-refresh");
});

test("a refresh that brings no new refresh token reads the item once and does not write it again", async () => {
  const { credentials, run, signIn, time } = await setUpCredentials(undefined, { rotate: false });
  await signIn();
  credentials.operations.length = 0;
  time.pass(HOUR_MS);
  expect((await run(["api"])).data).toEqual({ token: refreshedAccessOf(1) });
  expect(credentials.operations).toEqual(["read"]);
  expect(credentials.secretOf(SERVER_ITEM)).toBe(refreshTokenOf(1));
});

test("a 401 refreshes from the credential store and fails TOKEN_REJECTED with the fresh set stored", async () => {
  const { credentials, provider, run, signIn } = await setUpCredentials();
  await signIn();
  const r = await run(["api", "--reject"]);
  expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_REJECTED"]);
  expect(provider.refreshes().map((each) => each.body.refresh_token)).toEqual([refreshTokenOf(1)]);
  expect(credentials.secretOf(SERVER_ITEM)).toBe(refreshedRefreshOf(1));
});

test("a Token Set whose item is gone from the credential store ends as a refresh token the provider no longer takes", async () => {
  const { credentials, home, provider, run, signIn, time } = await setUpCredentials();
  await signIn();
  credentials.drop(SERVER_ITEM);
  time.pass(HOUR_MS - WITHIN_REFRESH_MARGIN_MS);
  const r = await run(["api"]);
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toContain("Run: acme auth login");
  expect(provider.refreshes()).toEqual([]);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
});

test("an unreachable credential store fails a refresh TOKEN_STORE_UNAVAILABLE naming it and AGENTCLI_TOKEN_STORE=file, and keeps the sign-in", async () => {
  const { credentials, provider, run, signIn, time, tokensIn } = await setUpCredentials();
  await signIn();
  const before = await tokensIn();
  credentials.becomeUnreachable(UNREACHABLE);
  time.pass(HOUR_MS);
  const r = await run(["api"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNAVAILABLE"]);
  expect(r.error?.message).toContain("the test's credential store");
  expect(r.error?.message).toContain(UNREACHABLE);
  expect(r.error?.hint).toContain("AGENTCLI_TOKEN_STORE=file");
  expect(provider.refreshes()).toEqual([]);
  expect(await tokensIn()).toEqual(before);
});

test("a login the credential store cannot keep fails TOKEN_STORE_UNAVAILABLE, stores nothing, and the next login starts a new flow", async () => {
  const { credentials, home, provider, run } = await setUpCredentials();
  await run(["auth", "login"]);
  credentials.becomeUnreachable(UNREACHABLE);
  provider.approve(1);
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNAVAILABLE"]);
  expect(r.stdout + r.stderr).not.toContain("secret-");
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
  const again = await run(["auth", "login"]);
  expect(again.data).toMatchObject({ state: "pending", userCode: userCodeOf(2) });
});

test("with AGENTCLI_TOKEN_STORE=file, the refresh token goes in tokens.json and the credential store is never reached", async () => {
  const { credentials, run, tokensIn, provider } = await setUpCredentials();
  const file = { AGENTCLI_TOKEN_STORE: "file" };
  await run(["auth", "login"], file);
  provider.approve(1);
  expect((await run(["auth", "login"], file)).data).toEqual({ state: "signed-in", server: PROD });
  expect(await tokensIn()).toMatchObject({ refreshToken: refreshTokenOf(1) });
  expect(credentials.operations).toEqual([]);
});

test("AGENTCLI_TOKEN_STORE takes only credential-store or file", async () => {
  const { run } = await setUpCredentials();
  const r = await run(["api"], { AGENTCLI_TOKEN_STORE: "keychain" });
  expect([r.exitCode, r.error?.code]).toEqual([2, "ENV_INVALID"]);
});

test("a sign-in whose refresh token is in the credential store is still refreshed from it with AGENTCLI_TOKEN_STORE=file, which keeps the new one in tokens.json", async () => {
  const { credentials, provider, run, signIn, time, tokensIn } = await setUpCredentials();
  await signIn();
  time.pass(HOUR_MS);
  const r = await run(["api"], { AGENTCLI_TOKEN_STORE: "file" });
  expect(r.data).toEqual({ token: refreshedAccessOf(1) });
  expect(provider.refreshes().map((each) => each.body.refresh_token)).toEqual([refreshTokenOf(1)]);
  expect(await tokensIn()).toMatchObject({ refreshToken: refreshedRefreshOf(1) });
  expect(credentials.secretOf(SERVER_ITEM)).toBe(refreshTokenOf(1));
});

test("logout revokes the refresh token the credential store holds, then clears tokens.json and the item", async () => {
  const { credentials, home, provider, run, signIn } = await setUpCredentials();
  await signIn();
  const r = await run(["auth", "logout"]);
  expect(r.data).toEqual({ revoked: true, cleared: true });
  expect(provider.revocations().map((each) => each.body.token)).toEqual([refreshTokenOf(1)]);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
  expect(credentials.size()).toBe(0);
});

test("logout with the credential store unreachable still signs out, revoking the access token, and logs the refresh token left behind", async () => {
  const { credentials, home, provider, run, signIn } = await setUpCredentials();
  await signIn();
  credentials.becomeUnreachable(UNREACHABLE);
  const r = await run(["auth", "logout"]);
  expect(r.data).toEqual({ revoked: true, cleared: true });
  expect(provider.revocations().map((each) => each.body.token)).toEqual([accessTokenOf(1)]);
  expect(existsSync(join(authDir(home), "tokens.json"))).toBe(false);
  expect(r.stderr).toContain(UNREACHABLE);
  expect(r.stderr).toContain("The next login replaces it");
});

test("a tokens.json that holds a refresh token and also says the credential store holds one is damaged", async () => {
  const { home, run } = await setUpCredentials();
  await storeTokens(home, {
    accessToken: "stored-1",
    id: "set-1",
    afterRejection: false,
    refreshToken: "secret-refresh-file",
    refreshTokenIn: "credential-store",
  });
  const r = await run(["api"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
});

test("each Account's refresh token is its own item, named by the server folder and the Account's key, and logout clears only its own", async () => {
  const { credentials, run, signIn } = await setUpCredentials(accountsCredentialsCli);
  await signIn({ key: "UCalice", label: "Alice" });
  await signIn({ key: "UCbob", label: "Bob" });
  const alice = { service: SERVICE, account: "https_id.example.com/UCalice" };
  const bob = { service: SERVICE, account: "https_id.example.com/UCbob" };
  expect(credentials.secretOf(alice)).toBe(refreshTokenOf(1));
  expect(credentials.secretOf(bob)).toBe(refreshTokenOf(2));
  expect((await run(["auth", "logout", "--account", "UCalice"])).data).toEqual({
    revoked: true,
    cleared: true,
  });
  expect(credentials.secretOf(alice)).toBeUndefined();
  expect(credentials.secretOf(bob)).toBe(refreshTokenOf(2));
});
