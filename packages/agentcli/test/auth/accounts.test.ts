import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../../src/index.ts";
import {
  ALICE,
  ALICE_FOLDER,
  acmeAuth,
  accountsCli,
  BOB,
  BOB_FOLDER,
  identities,
  identified,
  setUpAccounts,
  write,
} from "./accounts-fixture.ts";
import {
  authDir,
  cli,
  EPOCH_MS,
  fakeClock,
  PROD,
  SERVER_ENV,
  scratch,
  TOKEN_ENV,
} from "./fixture.ts";
import { accessTokenOf, FEW_POLLS_INTERVAL_S, refreshedAccessOf } from "./provider.ts";

const HOUR_MS = 3_600_000;

const handingBack = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    auth: { login: acmeAuth.login, logout: acmeAuth.logout, status: acmeAuth.status },
    write,
    finish: defineCommand({
      summary: "Hand back the write call as the Account this call acts as.",
      input: z.object({}),
      output: z.object({ finish: z.string() }),
      uses: { auth: acmeAuth.auth },
      run: (_input, ctx) => ({
        finish: ctx.commandLine(write, { account: ctx.auth.account?.key }),
      }),
    }),
  },
});

test("ctx.commandLine names the Account auth acts as with --account, and leaves it out under the token env", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const surroundings = { fetch: s.provider.fetch, clock: s.time.clock };
  const signedIn = await handingBack.run(["finish"], {
    env: { XDG_CONFIG_HOME: s.home },
    ...surroundings,
  });
  expect(signedIn.data).toEqual({ finish: `acme write --account ${ALICE.key}` });
  const fromEnv = await handingBack.run(["finish"], {
    env: { XDG_CONFIG_HOME: s.home, [TOKEN_ENV]: "env-token" },
    ...surroundings,
  });
  expect(fromEnv.data).toEqual({ finish: "acme write" });
});

test("login runs identify on the new token and stores the Token Set in that Account's folder, naming it", async () => {
  const s = await setUpAccounts();
  const { started, done } = await s.signIn(ALICE);
  expect(started.data).toMatchObject({ state: "pending", server: PROD });
  expect(done.data).toEqual({ state: "signed-in", server: PROD, account: ALICE });
  expect(identified.at(-1)).toBe(accessTokenOf(1));
  expect(await s.tokensOf(ALICE_FOLDER)).toMatchObject({
    server: PROD,
    account: ALICE,
    accessToken: accessTokenOf(1),
  });
  expect(existsSync(join(authDir(s.home), "tokens.json"))).toBe(false);
});

test("a second login as another Account keeps the first, and status lists both with key, label and expiry", async () => {
  const s = await setUpAccounts({ interval: FEW_POLLS_INTERVAL_S });
  await s.signIn(ALICE);
  const again = await s.run(["auth", "login"]);
  expect(again.data).toMatchObject({ state: "pending" });
  await s.signIn(BOB);
  const status = await s.run(["auth", "status"]);
  expect(status.data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    accounts: [
      { key: ALICE.key, label: ALICE.label, expiresAt: expect.any(String) },
      { key: BOB.key, label: BOB.label, expiresAt: expect.any(String) },
    ],
  });
  const [alice] = (status.data as { accounts: { expiresAt: string }[] }).accounts;
  expect(Date.parse(alice?.expiresAt ?? "")).toBeGreaterThan(EPOCH_MS + HOUR_MS - HOUR_MS / 2);
});

test("status lists an Account past its expiry without a refresh token as expired, and is signed in only while another Account is", async () => {
  const s = await setUpAccounts({ refreshToken: false });
  await s.signIn(ALICE);
  s.time.pass(2 * HOUR_MS);
  await s.signIn(BOB);
  expect((await s.run(["auth", "status"])).data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    accounts: [
      { key: ALICE.key, label: ALICE.label, expiresAt: expect.any(String), expired: true },
      { key: BOB.key, label: BOB.label, expiresAt: expect.any(String) },
    ],
  });
  s.time.pass(2 * HOUR_MS);
  expect((await s.run(["auth", "status"])).data).toMatchObject({
    signedIn: false,
    accounts: [
      { key: ALICE.key, expired: true },
      { key: BOB.key, expired: true },
    ],
  });
  const read = await s.run(["read", "--account", ALICE.key]);
  expect([read.exitCode, read.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect((await s.run(["auth", "status"])).data).toMatchObject({
    accounts: [{ key: BOB.key, expired: true }],
  });
});

test("status reads an Account past its expiry that holds a refresh token as signed in", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  s.time.pass(2 * HOUR_MS);
  expect((await s.run(["auth", "status"])).data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    accounts: [{ key: ALICE.key, label: ALICE.label, expiresAt: expect.any(String) }],
  });
});

test("logging in again as a known Account replaces its Token Set and label", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const renamed = { key: ALICE.key, label: "Alice, renamed" };
  const { done } = await s.signIn(renamed);
  expect(done.data).toEqual({ state: "signed-in", server: PROD, account: renamed });
  expect(await s.tokensOf(ALICE_FOLDER)).toMatchObject({
    account: renamed,
    accessToken: accessTokenOf(2),
  });
  expect((await s.run(["auth", "status"])).data).toMatchObject({ accounts: [renamed] });
});

test("an identify that fails fails login with its error and stores nothing, and the next login starts a new flow", async () => {
  const s = await setUpAccounts();
  await s.run(["auth", "login"]);
  s.provider.approve(1);
  identities.delete(accessTokenOf(1));
  const failed = await s.run(["auth", "login"]);
  expect([failed.exitCode, failed.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(failed.error?.details).toEqual({ error: "unknown_token" });
  expect(await s.entries()).not.toContain(ALICE_FOLDER);
  expect((await s.run(["auth", "status"])).data).toMatchObject({ signedIn: false, accounts: [] });
  expect((await s.run(["auth", "login"])).data).toMatchObject({ state: "pending" });
  expect(s.provider.deviceRequests()).toHaveLength(2);
});

test("two calls polling one flow both end signed in as the Account the first stored, which is stored once", async () => {
  const s = await setUpAccounts();
  await s.run(["auth", "login"]);
  identities.set(accessTokenOf(1), ALICE);
  s.provider.approve(1);
  let firstDone: () => void = () => undefined;
  const firstEnded = new Promise<void>((resolve) => {
    firstDone = resolve;
  });
  let answered = 0;
  const laterAnswerOnceFirstEnds: typeof globalThis.fetch = async (input, init) => {
    const response = await s.provider.fetch(input, init);
    answered += 1;
    if (answered > 1) await firstEnded;
    return response;
  };
  const start = s.time.clock.now();
  const runs = [0, 1].map(() =>
    accountsCli.run(["auth", "login"], {
      env: { XDG_CONFIG_HOME: s.home },
      fetch: laterAnswerOnceFirstEnds,
      clock: fakeClock(start).clock,
    }),
  );
  void Promise.race(runs).then(firstDone);
  const both = await Promise.all(runs);
  expect(both.map((r) => r.data)).toEqual([
    { state: "signed-in", server: PROD, account: ALICE },
    { state: "signed-in", server: PROD, account: ALICE },
  ]);
  expect(await s.entries()).toEqual([ALICE_FOLDER]);
  expect(s.provider.deviceRequests()).toHaveLength(1);
});

test("a read takes no --account with one Account stored, and sends its token", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const r = await s.run(["read"]);
  expect(r.data).toEqual({ token: accessTokenOf(1), account: ALICE.key });
});

test("a read with several Accounts stored and no --account is a Usage Error naming them; --account picks one", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  const r = await s.run(["read"]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_REQUIRED"]);
  expect(r.error?.message).toContain(`${ALICE.key} (${ALICE.label})`);
  expect(r.error?.message).toContain(`${BOB.key} (${BOB.label})`);
  expect(r.error?.hint).toContain("--account");
  expect(r.error?.details).toEqual({ accounts: [ALICE, BOB] });
  expect((await s.run(["read", "--account", BOB.key])).data).toEqual({
    token: accessTokenOf(2),
    account: BOB.key,
  });
});

test("--account picks an Account by its label as well as by its key, and ctx.auth.account holds its key", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  expect((await s.run(["read", "--account", BOB.label])).data).toEqual({
    token: accessTokenOf(2),
    account: BOB.key,
  });
  expect((await s.run(["write", "--server", PROD, "--account", ALICE.label])).data).toEqual({
    account: ALICE.key,
  });
});

test("--account naming several Accounts, by their labels or as one's key and another's label, fails ACCOUNT_AMBIGUOUS listing them, with the hint to use the key", async () => {
  const s = await setUpAccounts();
  const twin = { key: "UCtwin", label: ALICE.label };
  const confusing = { key: "UCconfusing", label: BOB.key };
  for (const account of [ALICE, BOB, twin, confusing]) await s.signIn(account);
  for (const { value, candidates, other } of [
    { value: ALICE.label, candidates: [ALICE, twin], other: BOB },
    { value: BOB.key, candidates: [BOB, confusing], other: ALICE },
  ]) {
    const r = await s.run(["read", "--account", value]);
    expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_AMBIGUOUS"]);
    for (const { key, label } of candidates)
      expect(r.error?.message).toContain(`${key} (${label})`);
    expect(r.error?.message).not.toContain(`${other.key} (`);
    expect(r.error?.details).toEqual({ accounts: candidates });
    expect(r.error?.hint).toContain("key");
  }
});

test("labels that differ only in case fail ACCOUNT_AMBIGUOUS, an exact match counting no more than one in another case", async () => {
  const s = await setUpAccounts();
  const lower = { key: "UClower", label: "@handle" };
  const upper = { key: "UCupper", label: "@HANDLE" };
  await s.signIn(lower);
  await s.signIn(upper);
  for (const value of ["@handle", "@Handle"]) {
    const r = await s.run(["read", "--account", value]);
    expect([value, r.exitCode, r.error?.code]).toEqual([value, 2, "ACCOUNT_AMBIGUOUS"]);
    expect(r.error?.details).toEqual({ accounts: [lower, upper] });
  }
  expect((await s.run(["read", "--account", upper.key])).data).toMatchObject({
    account: upper.key,
  });
});

test("a label matches in any case and either Unicode normalization form, with no @ added or spaces trimmed", async () => {
  const s = await setUpAccounts();
  await s.signIn({ key: "UChandle", label: "@ngôntình" });
  for (const value of ["@ngôntình", "@NgônTình", "@NGÔNTÌNH", "@ngôntình".normalize("NFD")]) {
    const r = await s.run(["read", "--account", value]);
    expect([value, r.data]).toEqual([value, expect.objectContaining({ account: "UChandle" })]);
  }
  for (const value of ["ngôntình", " @ngôntình", "@ngôntình "]) {
    const r = await s.run(["read", "--account", value]);
    expect([value, r.error?.code]).toEqual([value, "ACCOUNT_NOT_FOUND"]);
  }
});

test("a write command requires --account even with one Account stored, since the Account is its Target", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const r = await s.run(["write", "--server", PROD]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_REQUIRED"]);
  expect(r.error?.message).toContain(ALICE.key);
  expect((await s.run(["write", "--server", PROD, "--account", ALICE.key])).data).toEqual({
    account: ALICE.key,
  });
  const dryRun = await s.run(["write", "--server", PROD, "--account", ALICE.key, "--dry-run"]);
  expect(dryRun.stderr).toContain(`"command":"acme write --server ${PROD} --account ${ALICE.key}"`);
});

test("a Dry Run without --account fails ACCOUNT_REQUIRED as the call would, so it never hands back a call missing it", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  for (const argv of [
    ["write", "--server", PROD, "--dry-run"],
    ["remove", "--video", "v1", "--server", PROD, "--dry-run"],
  ]) {
    const r = await s.run(argv);
    expect([argv, r.exitCode, r.error?.code, r.dryRun]).toEqual([
      argv,
      2,
      "ACCOUNT_REQUIRED",
      undefined,
    ]);
    expect(r.stderr).not.toContain('"command"');
  }
});

test("a destructive command requires --account even with one Account stored, while --confirm names its own Target", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const r = await s.run(["remove", "--video", "v1", "--server", PROD, "--confirm", "v1"]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_REQUIRED"]);
  expect(r.error?.message).toContain(ALICE.key);
  const done = await s.run([
    "remove",
    "--video",
    "v1",
    "--server",
    PROD,
    "--account",
    ALICE.key,
    "--confirm",
    "v1",
  ]);
  expect(done.data).toEqual({ account: ALICE.key, removed: "v1" });
});

test("--account naming no Account signed in fails ACCOUNT_NOT_FOUND, a Usage Error listing those that are, with the hint to name one or log in", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  const r = await s.run(["write", "--server", PROD, "--account", "UCnobody"]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_NOT_FOUND"]);
  expect(r.error?.message).toContain("UCnobody");
  expect(r.error?.message).toContain(`${ALICE.key} (${ALICE.label})`);
  expect(r.error?.details).toEqual({ accounts: [ALICE, BOB] });
  expect(r.error?.hint).toContain("--account");
  expect(r.error?.hint).toContain("acme auth login");
  expect(r.stderr).not.toContain('"next"');
});

test("with the env file's token ignored for the environment's server, ACCOUNT_NOT_FOUND's hint says why too", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const envFile = join(s.home, "env");
  await writeFile(
    envFile,
    `${TOKEN_ENV}=pat-file
`,
  );
  const r = await s.run(["read", "--account", "UCnobody"], { [SERVER_ENV]: PROD }, envFile);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_NOT_FOUND"]);
  expect(r.error?.hint).toBe(
    `Run it again with --account set to the key or label of one of them, or sign in another. ${TOKEN_ENV} in ${envFile} was ignored because ${SERVER_ENV} is set in the environment; set ${TOKEN_ENV} in the environment too, or sign in. Run: acme auth login`,
  );
});

test("a key matches exactly: one typed in another case names no Account", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const r = await s.run(["read", "--account", ALICE.key.toUpperCase()]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_NOT_FOUND"]);
});

test("with no Account stored, a read and a write fail AUTH_REQUIRED with the hint to log in, with --account or without, in a Dry Run too", async () => {
  const s = await setUpAccounts();
  for (const argv of [
    ["read"],
    ["write", "--server", PROD],
    ["write", "--server", PROD, "--account", ALICE.key],
    ["write", "--server", PROD, "--account", ALICE.key, "--dry-run"],
    ["remove", "--video", "v1", "--server", PROD, "--account", ALICE.key, "--dry-run"],
  ]) {
    const r = await s.run(argv);
    expect([argv, r.exitCode, r.error?.code, r.dryRun]).toEqual([
      argv,
      5,
      "AUTH_REQUIRED",
      undefined,
    ]);
    expect(r.error?.hint).toContain("Run: acme auth login");
  }
});

test("with the token variable set, --account is a Usage Error, and without it the variable's token is sent", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  const env = { [TOKEN_ENV]: "secret-env-token" };
  const refused = await s.run(["read", "--account", ALICE.key], env);
  expect([refused.exitCode, refused.error?.code]).toEqual([2, "ACCOUNT_WITH_TOKEN"]);
  expect(refused.error?.message).toContain(TOKEN_ENV);
  expect((await s.run(["read"], env)).data).toEqual({ token: "secret-env-token" });
  expect((await s.run(["write", "--server", PROD], env)).data).toEqual({});
  expect((await s.run(["auth", "status"], env)).data).toEqual({
    signedIn: true,
    server: PROD,
    source: "env",
    variable: TOKEN_ENV,
  });
});

test("logout requires --account and signs out only that Account, revoking its token", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  const bare = await s.run(["auth", "logout"]);
  expect([bare.exitCode, bare.error?.code]).toEqual([2, "ACCOUNT_REQUIRED"]);
  expect(bare.error?.message).toContain(BOB.key);
  expect(bare.error?.details).toEqual({ accounts: [ALICE, BOB] });
  const out = await s.run(["auth", "logout", "--account", ALICE.key]);
  expect(out.data).toEqual({ revoked: true, cleared: true });
  expect(s.provider.revocations().map((r) => r.body.token)).toEqual(["secret-refresh-1"]);
  expect((await s.run(["auth", "status"])).data).toMatchObject({ accounts: [BOB] });
  expect((await s.run(["read"])).data).toEqual({ token: accessTokenOf(2), account: BOB.key });
  const again = await s.run(["auth", "logout", "--account", ALICE.key]);
  expect(again.data).toEqual({ revoked: false, cleared: false });
});

test("logout --account takes an Account's label in any case too, and a value no Account has is taken as a key", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  const shouted = ALICE.label.toUpperCase();
  const plan = await s.run(["auth", "logout", "--account", shouted, "--dry-run"]);
  expect(plan.data).toMatchObject({ account: ALICE.key });
  const out = await s.run(["auth", "logout", "--account", shouted]);
  expect(out.data).toEqual({ revoked: true, cleared: true });
  expect((await s.run(["auth", "status"])).data).toMatchObject({ accounts: [BOB] });
  const unknown = await s.run(["auth", "logout", "--account", ALICE.label]);
  expect(unknown.data).toEqual({ revoked: false, cleared: false });
});

test("logout --account naming several Accounts fails ACCOUNT_AMBIGUOUS and signs out none", async () => {
  const s = await setUpAccounts();
  const twin = { key: "UCtwin", label: ALICE.label };
  await s.signIn(ALICE);
  await s.signIn(twin);
  const r = await s.run(["auth", "logout", "--account", ALICE.label]);
  expect([r.exitCode, r.error?.code]).toEqual([2, "ACCOUNT_AMBIGUOUS"]);
  expect(r.error?.message).toContain(`${twin.key} (${twin.label})`);
  expect(r.error?.details).toEqual({ accounts: [ALICE, twin] });
  expect((await s.run(["auth", "status"])).data).toMatchObject({ accounts: [ALICE, twin] });
});

test("with an Account's sign-in damaged, logout --account still clears an Account by its key, as the hint says", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  await writeFile(join(authDir(s.home), BOB_FOLDER, "tokens.json"), "{not json");
  const read = await s.run(["read", "--account", ALICE.key]);
  expect(read.error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect(read.error?.hint).toContain("logout --account");
  const out = await s.run(["auth", "logout", "--account", BOB.key]);
  expect(out.data).toMatchObject({ cleared: true });
  expect((await s.run(["auth", "status"])).data).toMatchObject({ accounts: [ALICE] });
});

test("a refresh near expiry renews only the named Account's Token Set", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  s.time.pass(HOUR_MS);
  const r = await s.run(["read", "--account", ALICE.key]);
  expect(r.data).toEqual({ token: refreshedAccessOf(1), account: ALICE.key });
  expect(await s.tokensOf(ALICE_FOLDER)).toMatchObject({
    account: ALICE,
    accessToken: refreshedAccessOf(1),
  });
  expect(await s.tokensOf(BOB_FOLDER)).toMatchObject({ accessToken: accessTokenOf(2) });
});

test("a 401 refreshes the Account's set and fails TOKEN_REJECTED; another 401 signs out that Account alone", async () => {
  const s = await setUpAccounts();
  await s.signIn(ALICE);
  await s.signIn(BOB);
  s.provider.revoke(accessTokenOf(1));
  const first = await s.run(["read", "--account", ALICE.key]);
  expect(first.error?.code).toBe("TOKEN_REJECTED");
  s.provider.revoke(refreshedAccessOf(1));
  const second = await s.run(["read", "--account", ALICE.key]);
  expect(second.error?.code).toBe("AUTH_REQUIRED");
  expect((await s.run(["auth", "status"])).data).toMatchObject({ accounts: [BOB] });
});

test("an Account's folder is named by ADR 0023's rule with dots encoded, so no key reaches outside the server's folder", async () => {
  const s = await setUpAccounts();
  const keys = ["..", "lock", "device.json", "a/b", "é"];
  for (const key of keys) await s.signIn({ key, label: key });
  expect(await s.entries()).toEqual(
    ["%2E%2E", "a%2Fb", "device%2Ejson", "lock", "%C3%A9"].toSorted(),
  );
  const status = (await s.run(["auth", "status"])).data as { accounts: { key: string }[] };
  expect(status.accounts.map((each) => each.key).toSorted()).toEqual(keys.toSorted());
});

test("a long key's folder keeps a readable start and ends in ~ and a hash, and two long keys get two folders", async () => {
  const s = await setUpAccounts();
  const long = (end: string) => `${"k".repeat(120)}${end}`;
  await s.signIn({ key: long("1"), label: "one" });
  await s.signIn({ key: long("2"), label: "two" });
  const folders = await s.entries();
  expect(folders).toHaveLength(2);
  for (const folder of folders) expect(folder).toMatch(/^k{67}~[0-9a-f]{32}$/);
  expect((await s.run(["read", "--account", long("2")])).data).toMatchObject({
    account: long("2"),
  });
});

test("a CLI without identify has no --account flag", async () => {
  const home = await scratch();
  const r = await cli.run(["token", "--account", "x"], { env: { XDG_CONFIG_HOME: home } });
  expect(r.error?.code).toBe("UNKNOWN_FLAG");
});

test("status lists each Account's scope as granted, and none for an Account granted none", async () => {
  const s = await setUpAccounts({ scope: "read" });
  await s.signIn(ALICE);
  s.provider.grantScope(undefined);
  await s.signIn(BOB);
  expect((await s.run(["auth", "status"])).data).toEqual({
    signedIn: true,
    server: PROD,
    source: "store",
    accounts: [
      { key: ALICE.key, label: ALICE.label, expiresAt: expect.any(String), scope: "read" },
      { key: BOB.key, label: BOB.label, expiresAt: expect.any(String) },
    ],
  });
});

test.each([["write"], ["remove"]])(
  "%s's --schema lists --server and --account under required, and help prints them required",
  async (command) => {
    const schema = (await accountsCli.run([command, "--schema"])).data;
    expect(schema).toHaveProperty("input.required", expect.arrayContaining(["server", "account"]));
    const help = (await accountsCli.run([command, "--help"])).stdout;
    expect(help).toMatch(/--server <string> .*\(required\)/);
    expect(help).toMatch(/--account <string> .*\(required\)/);
  },
);

test("a read's --schema and help keep --server and --account optional", async () => {
  const schema = (await accountsCli.run(["read", "--schema"])).data;
  expect(schema).not.toHaveProperty("input.required");
  const help = (await accountsCli.run(["read", "--help"])).stdout;
  expect(help).toMatch(/--server <string> /);
  expect(help).not.toMatch(/--server <string> .*\(required/);
  expect(help).toMatch(/--account <string> /);
  expect(help).not.toMatch(/--account <string> .*\(required/);
});

test("logout's --schema lists --account under required, and help prints it required", async () => {
  const schema = (await accountsCli.run(["auth", "logout", "--schema"])).data;
  expect(schema).toHaveProperty("input.required", ["account"]);
  const help = (await accountsCli.run(["auth", "logout", "--help"])).stdout;
  expect(help).toMatch(/--account <string> .*\(required\)/);
});

test("without identify, logout declares no --account and none of the ACCOUNT_ errors", async () => {
  const schema = (await cli.run(["auth", "logout", "--schema"])).data;
  expect(schema).not.toHaveProperty("input.properties.account");
  expect(JSON.stringify(schema)).not.toContain("ACCOUNT_");
});
