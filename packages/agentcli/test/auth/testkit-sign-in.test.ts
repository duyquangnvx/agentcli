import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { type Cli, createCli, defineCommand } from "@duyquangnvx/agentcli";
import { type Account, oauth, loopbackGrant } from "@duyquangnvx/agentcli/auth";
import { signIn } from "@duyquangnvx/agentcli/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { accountsCli } from "./accounts-fixture.ts";
import {
  AUTHORIZATION_ENDPOINT,
  CLIENT_ID,
  CLIENT_SECRET,
  CODE_REVOCATION_ENDPOINT,
  CODE_TOKEN_ENDPOINT,
  codeAccessOf,
  fakeCodeProvider,
} from "./code-provider.ts";
import { authDir, fakeClock, PROD, scratch } from "./fixture.ts";
import { loopbackCli } from "./loopback-fixture.ts";
import { fakeProvider } from "./provider.ts";

const LISTENER_VARIABLE = "AGENTCLI_LOOPBACK_FLOW";

const WELL_UNDER_DEFAULT_TIMEOUT_MS = 2000;

const ALICE: Account = { key: "UCalice", label: "Alice's Channel" };

const identities = new Map<string, Account>();

afterEach(() => {
  identities.clear();
});

const grant = () =>
  loopbackGrant({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    scope: "openid youtube",
    metadata: {
      authorizationEndpoint: AUTHORIZATION_ENDPOINT,
      tokenEndpoint: CODE_TOKEN_ENDPOINT,
      revocationEndpoint: CODE_REVOCATION_ENDPOINT,
    },
  });

const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant,
  tokenEnv: "ACME_TOKEN",
  tokenStore: "file",
  identify: async (token, ctx) => {
    const account = identities.get(token);
    if (account === undefined) throw ctx.invalid({ error: "unknown_token" });
    return account;
  },
});

const whoami = defineCommand({
  description: "Say which Account and token the call signs in with.",
  input: z.object({}),
  output: z.object({ account: z.string().optional(), token: z.string() }),
  uses: { auth },
  run: async (_input, ctx) => ({ account: ctx.auth.account?.key, token: await ctx.auth.token() }),
});

const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status }, whoami },
});

const withoutRedirectUri = oauth({
  env: z.object({}),
  grant: () => {
    const base = grant();
    return {
      ...base,
      authorization: async (call, request) => {
        const url = new URL((await base.authorization(call, request)).url);
        url.searchParams.delete("redirect_uri");
        return { url: url.href };
      },
    };
  },
  tokenEnv: "ACME_TOKEN",
  tokenStore: "file",
});

const cliWithoutRedirectUri = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login: withoutRedirectUri.login } },
});

const consented =
  (provider: ReturnType<typeof fakeCodeProvider>) =>
  (authorizationUrl: URL): URLSearchParams =>
    new URL(provider.consent(authorizationUrl.href)).searchParams;

const isClosed = async (url: string): Promise<boolean> =>
  fetch(url).then(
    () => false,
    () => true,
  );

const setUp = async () => {
  const env = { XDG_CONFIG_HOME: await scratch() };
  const provider = fakeCodeProvider();
  return { env, provider };
};

describe("signIn", () => {
  it("returns login's signed-in result naming the Account identify named, and stores a Token Set later calls sign in with", async () => {
    identities.set(codeAccessOf(1), ALICE);
    const { env, provider } = await setUp();

    const result = await signIn(cli, {
      env,
      fetch: provider.fetch,
      redirect: (authorizationUrl) => new URL(provider.consent(authorizationUrl.href)).searchParams,
    });

    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({ state: "signed-in", server: PROD, account: ALICE });
    const after = await cli.run(["whoami", "--account", ALICE.key], {
      env,
      fetch: provider.fetch,
    });
    expect(after.data).toEqual({ account: ALICE.key, token: codeAccessOf(1) });
  });

  it("fails as login reports the provider's error, storing no Token Set, and leaves no listener open", async () => {
    const { env, provider } = await setUp();
    let redirectUri = "";

    const result = await signIn(cli, {
      env,
      fetch: provider.fetch,
      redirect: (authorizationUrl) => {
        redirectUri = authorizationUrl.searchParams.get("redirect_uri") ?? "";
        return new URL(provider.consent(authorizationUrl.href, { deny: true })).searchParams;
      },
    });

    expect(result.exitCode).toBe(1);
    expect(result.error?.code).toBe("LOGIN_DENIED");
    expect(await isClosed(redirectUri)).toBe(true);
    expect((await cli.run(["auth", "status"], { env })).data).toMatchObject({ accounts: [] });
  });

  it("stops the listener a redirect with the wrong state left waiting, so login fails LOGIN_LISTENER_FAILED once its heartbeat is stale on clock", async () => {
    const { env, provider } = await setUp();
    let redirectUri = "";

    const result = await signIn(cli, {
      env,
      fetch: provider.fetch,
      clock: fakeClock().clock,
      redirect: (authorizationUrl) => {
        redirectUri = authorizationUrl.searchParams.get("redirect_uri") ?? "";
        const params = new URL(provider.consent(authorizationUrl.href)).searchParams;
        params.set("state", "forged");
        return params;
      },
    });

    expect(result.error?.code).toBe("LOGIN_LISTENER_FAILED");
    expect(provider.exchanges()).toHaveLength(0);
    expect(await isClosed(redirectUri)).toBe(true);
  });

  it(
    "fails LOGIN_LISTENER_FAILED at once on a wrong state when the test passes no clock",
    { timeout: WELL_UNDER_DEFAULT_TIMEOUT_MS },
    async () => {
      const { env, provider } = await setUp();

      const result = await signIn(cli, {
        env,
        fetch: provider.fetch,
        redirect: (authorizationUrl) => {
          const params = new URL(provider.consent(authorizationUrl.href)).searchParams;
          params.set("state", "forged");
          return params;
        },
      });

      expect(result.error?.code).toBe("LOGIN_LISTENER_FAILED");
    },
  );

  it("waits for a redirect answered asynchronously, and leaves no listener open once signed in", async () => {
    identities.set(codeAccessOf(1), ALICE);
    const { env, provider } = await setUp();
    let redirectUri = "";

    const result = await signIn(cli, {
      env,
      fetch: provider.fetch,
      redirect: async (authorizationUrl) => {
        redirectUri = authorizationUrl.searchParams.get("redirect_uri") ?? "";
        await new Promise((resolve) => setImmediate(resolve));
        return new URL(provider.consent(authorizationUrl.href)).searchParams;
      },
    });

    expect(result.data).toEqual({ state: "signed-in", server: PROD, account: ALICE });
    expect(await isClosed(redirectUri)).toBe(true);
  });

  it("returns login's failure when it fails before it is pending, without calling redirect", async () => {
    const { env, provider } = await setUp();
    await mkdir(authDir(env.XDG_CONFIG_HOME), { recursive: true });
    await writeFile(join(authDir(env.XDG_CONFIG_HOME), "loopback.json"), "not JSON");
    let redirected = false;

    const result = await signIn(cli, {
      env,
      fetch: provider.fetch,
      redirect: (authorizationUrl) => {
        redirected = true;
        return authorizationUrl.searchParams;
      },
    });

    expect(result.exitCode).toBe(1);
    expect(result.error?.code).toBe("TOKEN_STORE_UNREADABLE");
    expect(redirected).toBe(false);
  });

  it("fails at once, saying so, for a login that is not a Loopback Grant's", async () => {
    const time = fakeClock();
    const provider = fakeProvider(time.clock);

    await expect(
      signIn(accountsCli, {
        env: { XDG_CONFIG_HOME: await scratch() },
        fetch: provider.fetch,
        clock: time.clock,
        redirect: (authorizationUrl) => authorizationUrl.searchParams,
      }),
    ).rejects.toThrow(/did not start a Loopback Grant's listener/);
  });

  it("resolves to login's first result when it is already signed in, without calling redirect", async () => {
    const { env, provider } = await setUp();
    await signIn(loopbackCli, { env, fetch: provider.fetch, redirect: consented(provider) });
    let redirected = false;

    const again = await signIn(loopbackCli, {
      env,
      fetch: provider.fetch,
      redirect: (authorizationUrl) => {
        redirected = true;
        return authorizationUrl.searchParams;
      },
    });

    expect(again.data).toEqual({ state: "signed-in", server: PROD });
    expect(redirected).toBe(false);
    expect(provider.exchanges()).toHaveLength(1);
  });

  it("rejects, naming redirect_uri, when the authorization URL has none, without calling redirect", async () => {
    const { env, provider } = await setUp();
    let redirected = false;

    await expect(
      signIn(cliWithoutRedirectUri, {
        env,
        fetch: provider.fetch,
        redirect: (authorizationUrl) => {
          redirected = true;
          return authorizationUrl.searchParams;
        },
      }),
    ).rejects.toThrow(/redirect_uri/);
    expect(redirected).toBe(false);
  });

  it("rejects when the redirect reaches the listener with no query, as one that never reached the sign-in", async () => {
    const { env, provider } = await setUp();

    await expect(
      signIn(cli, { env, fetch: provider.fetch, redirect: () => new URLSearchParams() }),
    ).rejects.toThrow(/404/);
  });

  it("rejects with what a listener's cli.run rejected with, rather than dropping it", async () => {
    identities.set(codeAccessOf(1), ALICE);
    const { env, provider } = await setUp();
    const failing: Cli = {
      ...cli,
      run: async (argv, options) => {
        const result = await cli.run(argv, options);
        if (options?.env?.[LISTENER_VARIABLE] !== undefined) throw new Error("listener blew up");
        return result;
      },
    };

    await expect(
      signIn(failing, { env, fetch: provider.fetch, redirect: consented(provider) }),
    ).rejects.toThrow(AggregateError);
  });
});
