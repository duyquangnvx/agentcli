import { expect, test } from "vitest";

import { CredentialStoreUnavailable } from "../../src/auth/credential-store.ts";
import { refreshTokenHome } from "../../src/auth/store-refresh-token.ts";
import { memoryCredentials } from "./memory-credentials.ts";

const ITEM = { service: "agentcli:acme", account: "https_id.example.com" };
const UNREACHABLE = "no Secret Service on the session bus";

const homeOf = (writesTo: "file" | "credential-store") => {
  const credentials = memoryCredentials();
  const logged: string[] = [];
  const home = refreshTokenHome(
    { kind: writesTo, credentials: credentials.store },
    ITEM,
    (message) => logged.push(message),
  );
  return { credentials, home, logged };
};

test("with file chosen, a kept refresh token is recorded in tokens.json and read back from there, never reaching the credential store", async () => {
  const { credentials, home } = homeOf("file");
  const held = await home.keep("refresh-1");
  expect(await home.read(held)).toEqual({ kind: "read", token: "refresh-1" });
  await home.forget(held);
  expect(credentials.operations).toEqual([]);
});

test("with the credential store chosen, a kept refresh token goes to its item, not into what tokens.json records", async () => {
  const { credentials, home } = homeOf("credential-store");
  const held = await home.keep("refresh-1");
  expect(JSON.stringify(held)).not.toContain("refresh-1");
  expect(credentials.secretOf(ITEM)).toBe("refresh-1");
  expect(await home.read(held)).toEqual({ kind: "read", token: "refresh-1" });
});

test("a refresh token is read from where tokens.json recorded it, whichever home is chosen now", async () => {
  const fromFile = homeOf("file");
  const recordedInStore = await homeOf("credential-store").home.keep("refresh-1");
  fromFile.credentials.put(ITEM, "refresh-in-item");
  expect(await fromFile.home.read(recordedInStore)).toEqual({
    kind: "read",
    token: "refresh-in-item",
  });
  const inStore = homeOf("credential-store");
  const recordedInFile = await homeOf("file").home.keep("refresh-2");
  expect(await inStore.home.read(recordedInFile)).toEqual({ kind: "read", token: "refresh-2" });
  expect(inStore.credentials.operations).toEqual([]);
});

test("the credential store's item is written once for a refresh token it already holds", async () => {
  const { credentials, home } = homeOf("credential-store");
  const held = await home.keep("refresh-1");
  expect(await home.read(held)).toEqual({ kind: "read", token: "refresh-1" });
  await home.keep("refresh-1");
  expect(credentials.operations).toEqual(["write", "read"]);
});

test("an item that is gone reads as missing, and an unreachable credential store as unreachable, naming it and why", async () => {
  const { credentials, home } = homeOf("credential-store");
  const held = await home.keep("refresh-1");
  credentials.drop(ITEM);
  expect(await home.read(held)).toEqual({ kind: "missing" });
  credentials.becomeUnreachable(UNREACHABLE);
  expect(await home.read(held)).toEqual({
    kind: "unreachable",
    store: "the test's credential store",
    reason: UNREACHABLE,
  });
});

test("keeping a refresh token in an unreachable credential store fails CredentialStoreUnavailable", async () => {
  const { credentials, home } = homeOf("credential-store");
  credentials.becomeUnreachable(UNREACHABLE);
  await expect(home.keep("refresh-1")).rejects.toBeInstanceOf(CredentialStoreUnavailable);
});

test("forgetting removes the credential store's item, and logs one it cannot reach, leaving it for the next login", async () => {
  const { credentials, home, logged } = homeOf("credential-store");
  const held = await home.keep("refresh-1");
  await home.forget(held);
  expect(credentials.secretOf(ITEM)).toBeUndefined();
  await home.keep("refresh-2");
  credentials.becomeUnreachable(UNREACHABLE);
  await home.forget(held);
  expect(logged).toEqual([
    `The refresh token stays in the test's credential store, which could not be reached: ${UNREACHABLE}. The next login replaces it.`,
  ]);
});
