import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Cli } from "@duyquangnvx/agentcli";
import { signIn } from "@duyquangnvx/agentcli/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LOGIN_ERRORS } from "../../src/auth/errors.ts";
import { LISTENER_STALE_MS, LOOPBACK_FLOW_MS } from "../../src/auth/sign-in-loopback.ts";
import { codeAccessOf, codeRefreshOf, fakeCodeProvider } from "./code-provider.ts";
import { authDir, PROD, scratch } from "./fixture.ts";
import {
  LOGIN,
  loopbackAccountsCli,
  loopbackCli,
  loopbackIdentities,
  setUpLoopback,
} from "./loopback-fixture.ts";

type SetUp = Awaited<ReturnType<typeof setUpLoopback>>;
let current: SetUp | undefined;

const setUp = async (...args: Parameters<typeof setUpLoopback>): Promise<SetUp> => {
  current = await setUpLoopback(...args);
  return current;
};

afterEach(async () => {
  loopbackIdentities.clear();
  await current?.stop();
  current = undefined;
});

const LISTENER_BEATS_WITHIN = { timeout: 5000 };

type CodeProvider = ReturnType<typeof fakeCodeProvider>;

const pendingUrl = (data: unknown): string => {
  const { authorizationUrl } = data as { authorizationUrl: string };
  return authorizationUrl;
};

const isGone = async (path: string): Promise<boolean> =>
  access(path).then(
    () => false,
    () => true,
  );

describe("login with a Loopback Grant", () => {
  it("returns the authorization URL with next, and next reports the sign-in the redirect finished", async () => {
    const { run, provider, browse, fileOf } = await setUp();

    const started = await run();
    expect(started.exitCode).toBe(0);
    expect(started.data).toMatchObject({ state: "pending", server: "https://id.example.com" });
    expect(started.next).toEqual({ command: "acme auth login" });
    const url = new URL(pendingUrl(started.data));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const page = await browse(provider.consent(url.href));
    expect(page.status).toBe(200);
    expect(page.text).toContain("Signed in");

    const done = await run();
    expect(done.exitCode).toBe(0);
    expect(done.data).toEqual({ state: "signed-in", server: PROD });
    expect(done.next).toBeUndefined();
    expect(await fileOf("tokens.json")).toMatchObject({
      accessToken: codeAccessOf(1),
      refreshToken: codeRefreshOf(1),
    });
    expect(provider.exchanges()[0]?.body).toMatchObject({
      client_id: "acme-desktop",
      client_secret: "not-so-secret",
      redirect_uri: url.searchParams.get("redirect_uri"),
    });
  });

  it("keeps the code verifier off disk", async () => {
    const { run, storeDir, fileOf } = await setUp();
    await run();
    const flow = await fileOf("loopback.json");
    expect(JSON.stringify(flow)).not.toMatch(/verifier/i);
    expect(await isGone(join(storeDir, "tokens.json"))).toBe(true);
  });

  it("answers a redirect with the wrong state 400 and keeps listening for the right one", async () => {
    const { run, provider, browse } = await setUp();
    const started = await run();
    const redirect = new URL(provider.consent(pendingUrl(started.data)));
    const forged = new URL(redirect);
    forged.searchParams.set("state", "forged");

    expect((await browse(forged.href)).status).toBe(400);
    expect(provider.exchanges()).toHaveLength(0);

    expect((await browse(redirect.href)).status).toBe(200);
    expect((await run()).data).toEqual({ state: "signed-in", server: PROD });
  });

  it("fails AUTH_TIMEOUT when the flow expires while next waits, with a hint on where the redirect must go", async () => {
    const { run, time, fileOf } = await setUp();
    await run();
    time.pass(LOOPBACK_FLOW_MS - LISTENER_STALE_MS / 2);
    await vi.waitFor(async () => {
      const { heartbeatAt } = (await fileOf("loopback.json")) as { heartbeatAt: number };
      expect(heartbeatAt).toBe(time.clock.now());
    }, LISTENER_BEATS_WITHIN);

    const done = await run();
    expect(done.exitCode).toBe(1);
    expect(done.error?.code).toBe("AUTH_TIMEOUT");
    expect(done.error?.hint).toContain("machine running the CLI");
  });

  it("fails AUTH_TIMEOUT once for a flow that expired without an outcome, then starts a new one, and the expired flow's listener stops listening", async () => {
    const { run, time, provider, browse, listeners, storeDir } = await setUp();
    const first = await run();
    time.pass(LOOPBACK_FLOW_MS);

    const timedOut = await run();
    expect(timedOut.error?.code).toBe("AUTH_TIMEOUT");
    expect(await isGone(join(storeDir, "loopback.json"))).toBe(true);

    const second = await run();
    expect(pendingUrl(second.data)).not.toBe(pendingUrl(first.data));

    const replaced = await listeners[0];
    expect(replaced?.error?.code).toBe("LOGIN_CANCELLED");
    await expect(browse(provider.consent(pendingUrl(first.data)))).rejects.toThrow();
    expect(provider.exchanges()).toHaveLength(0);

    await browse(provider.consent(pendingUrl(second.data)));
    expect((await run()).data).toEqual({ state: "signed-in", server: PROD });
  });

  it("reports the failure an expired flow recorded once, then starts a new flow", async () => {
    const { run, time, provider, browse } = await setUp();
    const first = await run();
    await browse(provider.consent(pendingUrl(first.data), { deny: true }));
    time.pass(LOOPBACK_FLOW_MS);

    expect((await run()).error?.code).toBe("LOGIN_DENIED");
    expect((await run()).data).toMatchObject({ state: "pending" });
  });

  it("reports the Account an expired flow signed in as", async () => {
    const { run, time, provider, browse } = await setUp(loopbackAccountsCli);
    loopbackIdentities.set(codeAccessOf(1), { key: "UCalice", label: "Alice's Channel" });
    const started = await run();
    await browse(provider.consent(pendingUrl(started.data)));
    time.pass(LOOPBACK_FLOW_MS);

    expect((await run()).data).toEqual({
      state: "signed-in",
      server: PROD,
      account: { key: "UCalice", label: "Alice's Channel" },
    });
  });

  it("keeps listening when login stores the flow only after the listener started checking for it", async () => {
    const { run, provider, browse } = await setUp(undefined, { launchDelayMs: 1500 });
    const started = await run();

    expect((await browse(provider.consent(pendingUrl(started.data)))).text).toContain("Signed in");
    expect((await run()).data).toEqual({ state: "signed-in", server: PROD });
  });

  it("stops listening once the flow's expiresAt passes", async () => {
    const { run, time, provider, browse, listeners } = await setUp();
    const started = await run();
    time.pass(LOOPBACK_FLOW_MS);

    expect((await listeners[0])?.error?.code).toBe("LOGIN_CANCELLED");
    await expect(browse(provider.consent(pendingUrl(started.data)))).rejects.toThrow();
  });

  it("fails LOGIN_LISTENER_FAILED while next waits once the listener stops beating, and the next login starts a new flow", async () => {
    const { run, stop, storeDir } = await setUp();
    const first = await run();
    await stop();

    const dead = await run();
    expect(dead.error?.code).toBe("LOGIN_LISTENER_FAILED");
    expect(await isGone(join(storeDir, "loopback.json"))).toBe(true);

    const again = await run();
    expect(pendingUrl(again.data)).not.toBe(pendingUrl(first.data));
  });

  it("fails LOGIN_LISTENER_FAILED at once for a flow whose heartbeat is older than the threshold", async () => {
    const { run, stop, time } = await setUp();
    await run();
    await stop();
    time.pass(LISTENER_STALE_MS + 1);
    const before = time.clock.now();

    const dead = await run();
    expect(dead.error?.code).toBe("LOGIN_LISTENER_FAILED");
    expect(time.clock.now()).toBe(before);
  });

  it.each([...Object.keys(LOGIN_ERRORS), "UNAVAILABLE"])(
    "fails %s when the listener recorded a failure with that code",
    async (code) => {
      const { run, storeDir, time } = await setUp();
      await mkdir(storeDir, { recursive: true });
      const now = time.clock.now();
      await writeFile(
        join(storeDir, "loopback.json"),
        JSON.stringify({
          server: PROD,
          id: "flow-1",
          expiresAt: now + LOOPBACK_FLOW_MS,
          heartbeatAt: now,
          authorizationUrl: `${PROD}/authorize`,
          outcome: { kind: "failed", code, message: "Recorded.", hint: "Do this." },
        }),
      );
      const failed = await run();
      expect(failed.error).toMatchObject({ code, message: "Recorded.", hint: "Do this." });
      expect(await isGone(join(storeDir, "loopback.json"))).toBe(true);
    },
  );

  it("stops the listener when logout clears the pending flow", async () => {
    const { run, listeners } = await setUp();
    await run();
    expect((await run(["auth", "logout"])).data).toEqual({ revoked: false, cleared: true });
    expect((await listeners[0])?.error?.code).toBe("LOGIN_CANCELLED");
  });

  it("returns the same pending flow to a login while it is open", async () => {
    const { run, listeners, provider, browse } = await setUp();
    const first = await run();
    await browse(provider.consent(pendingUrl(first.data)));
    const again = await run();
    expect(again.data).toEqual({ state: "signed-in", server: PROD });
    expect(listeners).toHaveLength(1);
  });

  it("opens the browser only for a call a person reads, and a failure to open is logged", async () => {
    const quiet = await setUp();
    await quiet.run();
    expect(quiet.opened).toEqual([]);
    await quiet.stop();

    const shown = await setUp();
    await shown.run(LOGIN, { isTTY: true });
    expect(shown.opened).toEqual([pendingUrl(await shown.fileOf("loopback.json"))]);
    await shown.stop();

    const failing = await setUp(undefined, { openFails: true });
    const logged = await failing.run(LOGIN, { isTTY: true });
    expect(logged.exitCode).toBe(0);
    expect(logged.stderr).toContain("Could not open a browser");
  });

  it("fails LOGIN_LISTENER_FAILED at once, storing no flow, when the CLI runs in-process without main()", async () => {
    const { home, storeDir } = await setUp();
    const done = await loopbackCli.run(LOGIN, { env: { XDG_CONFIG_HOME: home } });
    expect(done.exitCode).toBe(1);
    expect(done.error?.code).toBe("LOGIN_LISTENER_FAILED");
    expect(done.error?.message).toContain("main()");
    expect(await isGone(join(storeDir, "loopback.json"))).toBe(true);
  });

  it("signs in as the Account identify names, in its own folder", async () => {
    const { run, provider, browse, home } = await setUp(loopbackAccountsCli);
    loopbackIdentities.set(codeAccessOf(1), { key: "UCalice", label: "Alice's Channel" });
    const started = await run();
    const page = await browse(provider.consent(pendingUrl(started.data)));
    expect(page.text).toContain("Alice's Channel");

    const done = await run();
    expect(done.data).toEqual({
      state: "signed-in",
      server: PROD,
      account: { key: "UCalice", label: "Alice's Channel" },
    });
    expect(await isGone(join(authDir(home), "%55%43alice", "tokens.json"))).toBe(false);

    const status = await run(["auth", "status"]);
    expect(status.data).toMatchObject({ accounts: [{ key: "UCalice" }] });
  });

  it("dry-runs a first login as starting a flow", async () => {
    const { run } = await setUp();
    const planned = await run([...LOGIN, "--dry-run"]);
    expect(planned.exitCode).toBe(0);
    expect(planned.dryRun).toBeDefined();
  });
});

describe("login with a Loopback Grant, signed in through signIn", () => {
  const signedInBy = async (
    cli: Cli,
    consent: (provider: CodeProvider, authorizationUrl: URL) => string,
  ) => {
    const home = await scratch();
    const env = { XDG_CONFIG_HOME: home };
    const provider = fakeCodeProvider();
    const result = await signIn(cli, {
      env,
      fetch: provider.fetch,
      redirect: (url) => new URL(consent(provider, url)).searchParams,
    });
    const run = (argv: readonly string[]) => cli.run(argv, { env, fetch: provider.fetch });
    return { result, run, storeDir: authDir(home) };
  };

  it("fails LOGIN_DENIED when the provider redirects with access_denied, storing nothing", async () => {
    const { result, storeDir } = await signedInBy(loopbackCli, (provider, url) =>
      provider.consent(url.href, { deny: true }),
    );
    expect(result.exitCode).toBe(1);
    expect(result.error?.code).toBe("LOGIN_DENIED");
    expect(await isGone(join(storeDir, "tokens.json"))).toBe(true);
    expect(await isGone(join(storeDir, "loopback.json"))).toBe(true);
  });

  it("fails AUTH_PROVIDER_INVALID naming a registered error the provider redirects with", async () => {
    const { result } = await signedInBy(loopbackCli, (provider, url) =>
      provider.consent(url.href, { error: "invalid_scope" }),
    );
    expect(result.error).toMatchObject({
      code: "AUTH_PROVIDER_INVALID",
      details: { error: "invalid_scope" },
    });
  });

  it("fails TOKEN_STORE_UNAVAILABLE naming the store folder when XDG_CONFIG_HOME is a regular file", async () => {
    const notAFolder = join(await scratch(), "config");
    await writeFile(notAFolder, "");
    const provider = fakeCodeProvider();
    const result = await signIn(loopbackCli, {
      env: { XDG_CONFIG_HOME: notAFolder },
      fetch: provider.fetch,
      redirect: (url) => new URL(provider.consent(url.href)).searchParams,
    });
    expect([result.exitCode, result.error?.code]).toEqual([1, "TOKEN_STORE_UNAVAILABLE"]);
    expect(result.error?.message).toContain(authDir(notAFolder));
    expect(result.error?.hint).toContain("XDG_CONFIG_HOME");
  });

  it("fails as identify does, storing nothing", async () => {
    const { result, run } = await signedInBy(loopbackAccountsCli, (provider, url) =>
      provider.consent(url.href),
    );
    expect(result.error).toMatchObject({
      code: "AUTH_PROVIDER_INVALID",
      details: { error: "unknown_token" },
    });
    expect((await run(["auth", "status"])).data).toMatchObject({ accounts: [] });
  });
});
