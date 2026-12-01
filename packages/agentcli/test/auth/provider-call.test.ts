import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { type DeviceGrant, oauth, type ProviderCall } from "@duyquangnvx/agentcli/auth";
import { expect, test } from "vitest";
import { z } from "zod";

import { fakeClock, scratch } from "./fixture.ts";

const SERVER = "https://id.example.com";
const LIFETIME_S = 3600;
const MS_PER_S = 1000;
const RETRY_AT = "2027-01-15T08:30:00.000Z";

type Failing = (call: ProviderCall) => Error;

interface Script {
  poll?: Failing;
  refresh?: Failing;
  revoke?: Failing;
  scope?: string;
}

const grantOf = (script: Script): DeviceGrant<object, object> => ({
  kind: "device",
  server: SERVER,
  flowData: z.object({}),
  tokenData: z.object({}),
  start: async () => ({
    userCode: "USER-1",
    verificationUri: `${SERVER}/device`,
    expiresIn: 600,
    interval: 5,
    data: {},
  }),
  poll: async (call) => {
    if (script.poll) throw script.poll(call);
    return {
      kind: "approved",
      tokens: {
        accessToken: "access-1",
        expiresIn: LIFETIME_S,
        refreshToken: "refresh-1",
        ...(script.scope === undefined ? {} : { scope: script.scope }),
        data: {},
      },
    };
  },
  refresh: async (call) => {
    if (script.refresh) throw script.refresh(call);
    return { kind: "refreshed", tokens: { accessToken: "access-2", data: {} } };
  },
  revocation: () => async (call) => {
    if (script.revoke) throw script.revoke(call);
  },
});

const setUp = async () => {
  const home = await scratch();
  const time = fakeClock();
  const script: Script = {};
  const { login, logout, status, auth } = oauth({
    env: z.object({}),
    grant: () => grantOf(script),
    tokenEnv: "ID_TOKEN",
    tokenStore: "file",
  });
  const cli = createCli({
    name: "id",
    version: "1.0.0",
    commands: {
      auth: { login, logout, status },
      token: defineCommand({
        description: "Return the token a command would send.",
        input: z.object({}),
        uses: { auth },
        run: async (_input, ctx) => ({ token: await ctx.auth.token() }),
      }),
    },
  });
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, clock: time.clock });
  const signIn = async () => {
    await run(["auth", "login"]);
    await run(["auth", "login"]);
  };
  return { time, script, run, signIn };
};

test("a poll the Device Grant fails as unavailable with a retryAt ends login UNAVAILABLE, naming when to re-run", async () => {
  const { script, run } = await setUp();
  await run(["auth", "login"]);
  script.poll = (call) => call.unavailable({ retryAt: new Date(RETRY_AT), details: { code: 4 } });
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.error?.code]).toEqual([4, "UNAVAILABLE"]);
  expect(r.error?.details).toEqual({ code: 4, retryAt: RETRY_AT });
  expect(r.error?.hint).toBe(`Re-run the same command after ${RETRY_AT}.`);
});

test.each([
  ["an invalid retryAt is dropped", { retryAt: new Date("not a date") }, undefined],
  ["details cannot set retryAt", { details: { retryAt: "soon", code: 4 } }, { code: 4 }],
])("%s: the error names no retry time and says to re-run later", async (_, problem, details) => {
  const { script, run } = await setUp();
  await run(["auth", "login"]);
  script.poll = (call) => call.unavailable(problem);
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.error?.code]).toEqual([4, "UNAVAILABLE"]);
  expect(r.error?.details).toEqual(details);
  expect(r.error?.hint).toBe("Re-run the same command later.");
});

test("invalid() puts its details beside error in the error's details", async () => {
  const { script, run } = await setUp();
  await run(["auth", "login"]);
  script.poll = (call) =>
    call.invalid({ error: "access_denied", details: { trace: "AbC123", error: "overridden" } });
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(r.error?.details).toEqual({ trace: "AbC123", error: "access_denied" });
});

test("a refresh the Device Grant fails as unavailable fails the command UNAVAILABLE and keeps the sign-in", async () => {
  const { time, script, run, signIn } = await setUp();
  await signIn();
  time.pass(LIFETIME_S * MS_PER_S);
  script.refresh = (call) => call.unavailable();
  const r = await run(["token"]);
  expect([r.exitCode, r.error?.code]).toEqual([4, "UNAVAILABLE"]);
  expect(r.error?.hint).toBe("Re-run the same command later.");
  delete script.refresh;
  expect((await run(["token"])).data).toEqual({ token: "access-2" });
});

test("a revocation the Device Grant fails as unavailable is logged, and logout still clears the sign-in", async () => {
  const { script, run, signIn } = await setUp();
  await signIn();
  script.revoke = (call) => call.unavailable();
  const r = await run(["auth", "logout"]);
  expect([r.exitCode, r.data]).toEqual([0, { revoked: false, cleared: true }]);
  expect(r.stderr).toContain(
    "The provider did not revoke the token: The sign-in provider turned the request away for now, such as for a rate limit.",
  );
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: SERVER });
});

test("a scope the Device Grant returns is stored as it was given, and one RFC 6749 does not allow fails login AUTH_PROVIDER_INVALID", async () => {
  const given = await setUp();
  given.script.scope = "repo,gist read:org";
  await given.signIn();
  expect((await given.run(["auth", "status"])).data).toMatchObject({ scope: "repo,gist read:org" });

  for (const scope of ['read "write"', "read  write", " read", "read\twrite"]) {
    const refused = await setUp();
    refused.script.scope = scope;
    await refused.run(["auth", "login"]);
    const r = await refused.run(["auth", "login"]);
    expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
    expect((await refused.run(["auth", "status"])).data).toMatchObject({ signedIn: false });
  }
});
