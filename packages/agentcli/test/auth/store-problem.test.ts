import { expect, test } from "vitest";

import { type StoreErrors, storeError } from "../../src/auth/store-problem.ts";
import { CliError } from "../../src/index.ts";

const DIR = "/home/op/.config/acme/auth/https_id.example.com";
const UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";
const fail = (code: string, message: string, options?: { hint?: string }) =>
  new CliError(code, message, options);
const logoutLine = (account?: string): string =>
  account === undefined ? "acme auth logout" : `acme auth logout --account ${account}`;

const auth: StoreErrors = { command: "auth", fail, logoutLine };
const login: StoreErrors = { command: "login", fail, logoutLine };
const logout: StoreErrors = { command: "logout", fail };

const shown = (error: Error) =>
  error instanceof CliError
    ? { code: error.code, message: error.message, hint: error.hint }
    : { thrown: error.message };

test("a damaged Token Set fails TOKEN_STORE_UNREADABLE with the logout that clears it, of its Account when it has one", () => {
  expect(shown(storeError({ kind: "unreadable", dir: DIR, holds: "token-set" }, auth))).toEqual({
    code: "TOKEN_STORE_UNREADABLE",
    message: UNREADABLE,
    hint: "Run: acme auth logout",
  });
  const inAccount = {
    kind: "unreadable",
    dir: `${DIR}/alice`,
    holds: "token-set",
    account: "alice",
  } as const;
  expect(shown(storeError(inAccount, login)).hint).toBe("Run: acme auth logout --account alice");
});

test("a damaged server folder of a CLI with Accounts names logout --account, or, from login, removing it by hand", () => {
  const where = { kind: "unreadable", dir: DIR, holds: "accounts" } as const;
  expect(shown(storeError(where, auth)).hint).toBe(
    `Run logout --account with the key of the damaged Account, or remove what is not a plain file in ${DIR} by hand.`,
  );
  expect(shown(storeError(where, login)).hint).toBe(
    `Remove what is not a plain file in ${DIR} by hand, then run login again.`,
  );
});

test("logout, which cannot clear what it cannot read, names removing it by hand", () => {
  for (const holds of ["token-set", "accounts"] as const) {
    expect(shown(storeError({ kind: "unreadable", dir: DIR, holds }, logout)).hint).toBe(
      `Remove what is not a plain file in ${DIR} by hand, then run logout again.`,
    );
  }
});

test("a busy store fails TOKEN_STORE_BUSY, with the cause kept", () => {
  const cause = new Error("held");
  const error = storeError({ kind: "busy" }, logout, cause);
  expect(shown(error)).toEqual({
    code: "TOKEN_STORE_BUSY",
    message:
      "Another call held the token store's lock or one of its files too long, or the wait was cancelled.",
    hint: undefined,
  });
  expect(error.cause).toBe(cause);
});

test("a store folder that cannot be made fails TOKEN_STORE_UNAVAILABLE, naming it and XDG_CONFIG_HOME", () => {
  expect(
    shown(storeError({ kind: "folder-unavailable", dir: DIR, errno: "EACCES" }, login)),
  ).toEqual({
    code: "TOKEN_STORE_UNAVAILABLE",
    message: `Could not create the token store folder ${DIR}: EACCES.`,
    hint: `Remove or move any file that stands in the path of ${DIR} and let this user write there, or set XDG_CONFIG_HOME to the absolute path of a folder this user can write to, then run the call again.`,
  });
});

test("an unreachable credential store fails TOKEN_STORE_UNAVAILABLE, naming AGENTCLI_TOKEN_STORE=file when new refresh tokens go there", () => {
  const unreachable = {
    kind: "credential-store-unavailable",
    store: "the macOS Keychain",
    reason: "the keychain is locked",
  } as const;
  expect(shown(storeError({ ...unreachable, writesTo: "credential-store" }, auth))).toEqual({
    code: "TOKEN_STORE_UNAVAILABLE",
    message: "Could not use the macOS Keychain for the refresh token: the keychain is locked.",
    hint: "Set AGENTCLI_TOKEN_STORE=file to keep refresh tokens in the config folder instead, then run login again.",
  });
  expect(shown(storeError({ ...unreachable, writesTo: "file" }, auth)).hint).toBe(
    "Run login again: it keeps the new refresh token in the config folder, without the credential store.",
  );
});

test("on a call that declares no TOKEN_STORE_UNAVAILABLE, an unavailable store's cause is what fails", () => {
  const cause = new Error("EACCES: permission denied, mkdir");
  expect(storeError({ kind: "folder-unavailable", dir: DIR, errno: "EACCES" }, logout, cause)).toBe(
    cause,
  );
});
