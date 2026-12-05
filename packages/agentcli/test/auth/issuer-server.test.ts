import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { deviceGrant, oauth } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { authDir, fakeClock, scratch, TOKEN_ENV } from "./fixture.ts";
import { fakeIssuer } from "./issuer-provider.ts";
import { DEVICE_ENDPOINT, fakeProvider, TOKEN_ENDPOINT } from "./provider.ts";

const ISSUER_ENV = "ACME_ISSUER";
const realm = (name: string): string => `https://id.example.com/realms/${name}`;
const REALM_A = realm("a");
const REALM_B = realm("b");
const REVOCATION_ENDPOINT = "https://id.example.com/revoke";

const documentOf = (issuer: string) => ({
  issuer,
  device_authorization_endpoint: DEVICE_ENDPOINT,
  token_endpoint: TOKEN_ENDPOINT,
  revocation_endpoint: REVOCATION_ENDPOINT,
});

const metadataUrlOf = (name: string): string =>
  `https://id.example.com/.well-known/oauth-authorization-server/realms/${name}`;

const { login, logout, status, auth } = oauth({
  env: z.object({ [ISSUER_ENV]: z.string().default(REALM_A).describe("The issuer to sign in to") }),
  grant: (env) => deviceGrant({ clientId: "acme-cli", metadata: { issuer: env[ISSUER_ENV] } }),
  tokenEnv: TOKEN_ENV,
  tokenStore: "file",
});

const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    auth: { login, logout, status },
    token: defineCommand({
      description: "Return the token the command would send.",
      input: z.object({}),
      uses: { auth },
      run: async (_input, ctx) => ({ token: await ctx.auth.token() }),
    }),
    change: defineCommand({
      description: "Change something on the Server.",
      effect: "write",
      input: z.object({}),
      output: z.object({ changed: z.boolean() }),
      uses: { auth },
      plan: () => ({ changed: true }),
      apply: (planned) => planned,
    }),
  },
});

const setUp = async () => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock, { tokenExpiresIn: 60 });
  const issuer = fakeIssuer(
    { [metadataUrlOf("a")]: documentOf(REALM_A), [metadataUrlOf("b")]: documentOf(REALM_B) },
    {},
    provider.fetch,
  );
  const run = (argv: readonly string[], issuerUrl: string = REALM_A) =>
    cli.run(argv, {
      env: { XDG_CONFIG_HOME: home, [ISSUER_ENV]: issuerUrl },
      fetch: issuer.fetch,
      clock: time.clock,
    });
  const signIn = async (issuerUrl: string) => {
    await run(["auth", "login"], issuerUrl);
    provider.approve();
    return run(["auth", "login"], issuerUrl);
  };
  return { home, time, provider, issuer, run, signIn };
};

test("two issuers on one origin are two Servers, each named by its issuer and with its own sign-in", async () => {
  const { home, run, signIn } = await setUp();

  const started = await run(["auth", "login"]);
  expect(started.data).toMatchObject({ state: "pending", server: REALM_A });
  expect((await signIn(REALM_A)).data).toEqual({ state: "signed-in", server: REALM_A });

  expect((await run(["auth", "status"], REALM_A)).data).toMatchObject({
    signedIn: true,
    server: REALM_A,
  });
  expect((await run(["auth", "status"], REALM_B)).data).toEqual({
    signedIn: false,
    server: REALM_B,
  });
  expect(existsSync(join(authDir(home, "https_id.example.com_%2Frealms%2Fa"), "tokens.json"))).toBe(
    true,
  );
});

test("--server restates an issuer Server by its issuer, and its origin alone names another Server", async () => {
  const { run, signIn } = await setUp();
  await signIn(REALM_A);

  expect((await run(["change", "--server", REALM_A])).data).toEqual({ changed: true });
  const mismatch = await run(["change", "--server", "https://id.example.com"]);
  expect(mismatch.error?.code).toBe("SERVER_MISMATCH");
  expect(mismatch.error?.message).toContain(`the environment picks ${REALM_A}`);
  expect((await run(["change", "--server", REALM_B])).error?.code).toBe("SERVER_MISMATCH");
});

test("status and a call with an unexpired token read no metadata", async () => {
  const { run, signIn, issuer } = await setUp();
  await signIn(REALM_A);
  const discovered = issuer.discoveries().length;

  await run(["auth", "status"]);
  await run(["token"]);

  expect(issuer.discoveries()).toHaveLength(discovered);
});

test("a refresh reads the metadata again and refreshes at the recorded token endpoint", async () => {
  const { run, signIn, issuer, provider, time } = await setUp();
  await signIn(REALM_A);
  time.pass(60_000);
  const discovered = issuer.discoveries().length;

  expect((await run(["token"])).data).toEqual({ token: "secret-access-r1" });

  expect(issuer.discoveries()).toHaveLength(discovered + 1);
  expect(provider.refreshes()).toHaveLength(1);
});

test("a refresh fails TOKEN_STORE_UNREADABLE, naming logout, when the issuer's token endpoint moved since the sign-in", async () => {
  const { run, signIn, issuer, provider, time } = await setUp();
  await signIn(REALM_A);
  time.pass(60_000);
  issuer.publish(metadataUrlOf("a"), {
    ...documentOf(REALM_A),
    token_endpoint: "https://id.example.com/v2/token",
  });

  const r = await run(["token"]);

  expect(r.error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect(r.error?.hint).toBe("Run: acme auth logout");
  expect(provider.refreshes()).toHaveLength(0);
});

test("a refresh fails UNAVAILABLE when the issuer's metadata cannot be read", async () => {
  const { run, signIn, issuer, provider, time } = await setUp();
  await signIn(REALM_A);
  time.pass(60_000);
  issuer.publish(metadataUrlOf("a"), () => new Response("down", { status: 503 }));

  expect((await run(["token"])).error?.code).toBe("UNAVAILABLE");
  expect(provider.refreshes()).toHaveLength(0);
});

test("logout reads the metadata again before it revokes, and still signs out when it cannot", async () => {
  const { run, signIn, issuer, provider } = await setUp();
  await signIn(REALM_A);
  issuer.publish(metadataUrlOf("a"), () => new Response("down", { status: 503 }));

  const r = await run(["auth", "logout"]);

  expect(r.data).toEqual({ revoked: false, cleared: true });
  expect(r.stderr).toContain("The provider did not revoke the token");
  expect(provider.revocations()).toHaveLength(0);

  issuer.publish(metadataUrlOf("a"), documentOf(REALM_A));
  await signIn(REALM_A);
  expect((await run(["auth", "logout"])).data).toEqual({
    revoked: true,
    cleared: true,
  });
  expect(provider.revocations()).toHaveLength(1);
});

test("a login resuming a pending flow fails TOKEN_STORE_UNREADABLE, polling nothing, when the issuer's token endpoint moved since the flow started", async () => {
  const { run, issuer, provider } = await setUp();
  await run(["auth", "login"]);
  issuer.publish(metadataUrlOf("a"), {
    ...documentOf(REALM_A),
    token_endpoint: "https://id.example.com/v2/token",
  });
  provider.approve();
  const polled = provider.polls().length;

  const r = await run(["auth", "login"]);

  expect(r.error?.code).toBe("TOKEN_STORE_UNREADABLE");
  expect(r.error?.hint).toBe("Run: acme auth logout");
  expect(provider.polls()).toHaveLength(polled);
  issuer.publish(metadataUrlOf("a"), documentOf(REALM_A));
  expect((await run(["auth", "login"])).data).toEqual({ state: "signed-in", server: REALM_A });
});

test("a login resuming a pending flow fails UNAVAILABLE, polling nothing, when the issuer's metadata cannot be read", async () => {
  const { run, issuer, provider } = await setUp();
  await run(["auth", "login"]);
  issuer.publish(metadataUrlOf("a"), () => new Response("down", { status: 503 }));
  provider.approve();
  const polled = provider.polls().length;

  expect((await run(["auth", "login"])).error?.code).toBe("UNAVAILABLE");
  expect(provider.polls()).toHaveLength(polled);
  issuer.publish(metadataUrlOf("a"), documentOf(REALM_A));
  expect((await run(["auth", "login"])).data).toEqual({ state: "signed-in", server: REALM_A });
});

test("a login resuming a pending flow reads the metadata once more and signs in when the token endpoint is unchanged", async () => {
  const { run, issuer, provider } = await setUp();
  await run(["auth", "login"]);
  provider.approve();
  const discovered = issuer.discoveries().length;

  expect((await run(["auth", "login"])).data).toEqual({ state: "signed-in", server: REALM_A });
  expect(issuer.discoveries()).toHaveLength(discovered + 1);
});

test("a login cancelled while it reads the issuer's metadata to resume a pending flow returns pending, exit 0, and polls nothing", async () => {
  const { home, time, run, issuer, provider } = await setUp();
  const first = await run(["auth", "login"]);
  const cancel = new AbortController();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    cancel.abort("SIGINT");
    throw init?.signal?.reason;
  };

  const r = await cli.run(["auth", "login"], {
    env: { XDG_CONFIG_HOME: home, [ISSUER_ENV]: REALM_A },
    fetch,
    clock: time.clock,
    signal: cancel.signal,
  });

  expect([r.exitCode, r.data]).toEqual([0, first.data]);
  expect(provider.polls()).toHaveLength(0);
  expect(issuer.discoveries()).toHaveLength(1);
});

test("a login keeps polling at the token endpoint it checked when device.json is rewritten after a slow_down", async () => {
  const { home, time, issuer, provider, run } = await setUp();
  await run(["auth", "login"]);
  provider.answerPolls("slow_down");
  provider.approve();
  const devicePath = join(authDir(home, "https_id.example.com_%2Frealms%2Fa"), "device.json");
  const moved = "https://id.example.com/v2/token";
  const sentToMoved: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === moved) sentToMoved.push(url);
    const response = await issuer.fetch(input, init);
    if (provider.polls().length === 1 && sentToMoved.length === 0) {
      const stored = JSON.parse(await readFile(devicePath, "utf8")) as {
        data: Record<string, unknown>;
      };
      await writeFile(
        devicePath,
        JSON.stringify({ ...stored, data: { ...stored.data, tokenEndpoint: moved } }),
      );
    }
    return response;
  };

  const r = await cli.run(["auth", "login"], {
    env: { XDG_CONFIG_HOME: home, [ISSUER_ENV]: REALM_A },
    fetch,
    clock: time.clock,
  });

  expect(r.data).toEqual({ state: "signed-in", server: REALM_A });
  expect(sentToMoved).toEqual([]);
});
