import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { type DeviceGrant, oauth, type ProviderCall } from "@duyquangnvx/agentcli/auth";
import { expect, test } from "vitest";
import { z } from "zod";

import { formOf, urlOf } from "../fetch-input.ts";
import { EPOCH_MS, fakeClock, scratch } from "./fixture.ts";

const GRAPH = "https://graph.facebook.com";
const LOGIN_URL = `${GRAPH}/v2.6/device/login`;
const STATUS_URL = `${GRAPH}/v2.6/device/login_status`;
const VERIFICATION_URI = "https://www.facebook.com/device";
const APP_ID = "1234";
const CLIENT_TOKEN = "secret-client-token";
const TOKEN_LIFETIME_S = 5_184_000;
const FLOW_LIFETIME_S = 420;
const INTERVAL_S = 5;
const MS_PER_S = 1000;

interface GraphError {
  readonly code: number;
  readonly subcode: number;
}
const PENDING: GraphError = { code: 31, subcode: 1_349_174 };
const SLOW_DOWN: GraphError = { code: 17, subcode: 1_349_172 };
const EXPIRED: GraphError = { code: 463, subcode: 1_349_152 };

const Started = z.object({
  code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  expires_in: z.number(),
  interval: z.number(),
});
const Approved = z.object({ access_token: z.string(), expires_in: z.number() });
const Failed = z.object({
  error: z.object({
    code: z.number(),
    error_subcode: z.number().optional(),
    fbtrace_id: z.string().optional(),
  }),
});
const RATE_LIMITED = new Set([4, 17, 32, 613]);

const FlowData = z.object({ code: z.string().min(1) });
const TokenData = z.object({});

const facebook = (
  appId: string,
  clientToken: string,
): DeviceGrant<z.infer<typeof FlowData>, z.infer<typeof TokenData>> => {
  const send = async (
    call: ProviderCall,
    url: string,
    fields: Readonly<Record<string, string>>,
    timeoutMs?: number,
  ): Promise<unknown> => {
    const response = await call.fetch(url, {
      method: "POST",
      body: new URLSearchParams({ access_token: `${appId}|${clientToken}`, ...fields }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    return response.json().catch(() => undefined);
  };
  return {
    kind: "device",
    server: GRAPH,
    flowData: FlowData,
    tokenData: TokenData,
    start: async (call) => {
      const started = Started.safeParse(await send(call, LOGIN_URL, { scope: "public_profile" }));
      if (!started.success) throw call.invalid();
      return {
        userCode: started.data.user_code,
        verificationUri: started.data.verification_uri,
        expiresIn: started.data.expires_in,
        interval: started.data.interval,
        data: { code: started.data.code },
      };
    },
    poll: async (call, flow, timeoutMs) => {
      const body = await send(call, STATUS_URL, { code: flow.data.code }, timeoutMs);
      const approved = Approved.safeParse(body);
      if (approved.success) {
        return {
          kind: "approved",
          tokens: {
            accessToken: approved.data.access_token,
            expiresIn: approved.data.expires_in,
            data: {},
          },
        };
      }
      const failed = Failed.safeParse(body);
      if (!failed.success) throw call.invalid();
      const { code, error_subcode, fbtrace_id } = failed.data.error;
      const is = (known: GraphError): boolean =>
        code === known.code && error_subcode === known.subcode;
      if (is(PENDING)) return { kind: "pending" };
      if (is(SLOW_DOWN)) return { kind: "slow-down" };
      if (is(EXPIRED)) return { kind: "expired" };
      const details = {
        code,
        ...(error_subcode === undefined ? {} : { error_subcode }),
        ...(fbtrace_id === undefined ? {} : { fbtrace_id }),
      };
      if (RATE_LIMITED.has(code)) throw call.unavailable({ details });
      throw call.invalid({ details });
    },
  };
};

const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () => facebook(APP_ID, CLIENT_TOKEN),
  tokenEnv: "FB_TOKEN",
  tokenStore: "file",
});

const cli = createCli({
  name: "fb",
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

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

interface Scripted extends GraphError {
  readonly status?: number;
}

const fakeGraph = () => {
  const requests: { url: string; body: Record<string, string> }[] = [];
  const script: Scripted[] = [];
  const approved = new Set<string>();
  let flows = 0;
  const graphError = ({ code, subcode, status }: Scripted): Response =>
    json({ error: { code, error_subcode: subcode, fbtrace_id: "AbCdEf123" } }, status);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = urlOf(input);
    const body = Object.fromEntries(formOf(init?.body));
    requests.push({ url, body });
    if (body.access_token !== `${APP_ID}|${CLIENT_TOKEN}`) {
      return graphError({ code: 190, subcode: 0 });
    }
    if (url === LOGIN_URL) {
      flows += 1;
      return json({
        code: `secret-code-${flows}`,
        user_code: `USER-${flows}`,
        verification_uri: VERIFICATION_URI,
        expires_in: FLOW_LIFETIME_S,
        interval: INTERVAL_S,
      });
    }
    if (url !== STATUS_URL) return new Response("not found", { status: 404 });
    const scripted = script.shift();
    if (scripted !== undefined) return graphError(scripted);
    if (!approved.has(body.code ?? "")) return graphError(PENDING);
    return json({ access_token: `secret-access-${body.code}`, expires_in: TOKEN_LIFETIME_S });
  };
  return {
    fetch,
    requests,
    answer: (...errors: Scripted[]) => script.push(...errors),
    approve: () => approved.add(`secret-code-${flows}`),
  };
};

const setUp = async () => {
  const home = await scratch();
  const time = fakeClock();
  const graph = fakeGraph();
  const run = (argv: readonly string[]) =>
    cli.run(argv, { env: { XDG_CONFIG_HOME: home }, fetch: graph.fetch, clock: time.clock });
  const signIn = async () => {
    await run(["auth", "login"]);
    graph.approve();
    return run(["auth", "login"]);
  };
  return { time, graph, run, signIn };
};

test("login waits through a pending and a slow-down answer, polling 5 s slower after it, then signs in", async () => {
  const { time, graph, run } = await setUp();
  const pending = await run(["auth", "login"]);
  expect(pending.data).toMatchObject({
    state: "pending",
    userCode: "USER-1",
    verificationUri: VERIFICATION_URI,
    server: GRAPH,
  });
  graph.answer(PENDING, SLOW_DOWN);
  graph.approve();
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.data]).toEqual([0, { state: "signed-in", server: GRAPH }]);
  expect(time.sleeps).toEqual([5000, 5000, 10_000]);
  expect(
    graph.requests.filter(({ url }) => url === STATUS_URL).map(({ body }) => body.code),
  ).toEqual(["secret-code-1", "secret-code-1", "secret-code-1"]);
  expect(r.stdout + r.stderr).not.toContain("secret-");
});

test.each([200, 403])(
  "a poll rate-limited on HTTP %i ends UNAVAILABLE, retryable, with the Graph API's identifiers, and keeps the flow for the next login",
  async (status) => {
    const { graph, run } = await setUp();
    await run(["auth", "login"]);
    graph.answer({ code: 17, subcode: 2_446_079, status });
    const r = await run(["auth", "login"]);
    expect([r.exitCode, r.error?.code]).toEqual([4, "UNAVAILABLE"]);
    expect(r.error?.details).toEqual({
      code: 17,
      error_subcode: 2_446_079,
      fbtrace_id: "AbCdEf123",
    });
    expect(r.error?.hint).toBe("Re-run the same command later.");
    graph.approve();
    expect((await run(["auth", "login"])).data).toEqual({ state: "signed-in", server: GRAPH });
  },
);

test("a poll the Graph API refuses ends AUTH_PROVIDER_INVALID with its identifiers in details", async () => {
  const { graph, run } = await setUp();
  await run(["auth", "login"]);
  graph.answer({ code: 190, subcode: 460 });
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "AUTH_PROVIDER_INVALID"]);
  expect(r.error?.details).toEqual({ code: 190, error_subcode: 460, fbtrace_id: "AbCdEf123" });
});

test("status after signing in names the Graph API's origin and when the token expires", async () => {
  const { run, signIn } = await setUp();
  await signIn();
  expect((await run(["auth", "status"])).data).toEqual({
    signedIn: true,
    server: GRAPH,
    source: "store",
    expiresAt: new Date(
      EPOCH_MS + INTERVAL_S * MS_PER_S + TOKEN_LIFETIME_S * MS_PER_S,
    ).toISOString(),
  });
  expect((await run(["token"])).data).toEqual({ token: "secret-access-secret-code-1" });
});

test("a flow the Graph API reports expired is replaced by a new one", async () => {
  const { graph, run } = await setUp();
  await run(["auth", "login"]);
  graph.answer(EXPIRED);
  const r = await run(["auth", "login"]);
  expect([r.exitCode, r.data]).toMatchObject([0, { state: "pending", userCode: "USER-2" }]);
});

test("a token past its expiry, which this Device Grant cannot refresh, fails AUTH_REQUIRED", async () => {
  const { time, graph, run, signIn } = await setUp();
  await signIn();
  const sent = graph.requests.length;
  time.pass(TOKEN_LIFETIME_S * MS_PER_S);
  const r = await run(["token"]);
  expect([r.exitCode, r.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  expect(r.error?.hint).toContain("Run: fb auth login");
  expect(graph.requests).toHaveLength(sent);
});

test("logout with a Device Grant that has no revocation clears the sign-in without calling the Graph API", async () => {
  const { graph, run, signIn } = await setUp();
  await signIn();
  const sent = graph.requests.length;
  expect((await run(["auth", "logout", "--dry-run"])).data).toEqual({ revoke: false, clear: true });
  expect((await run(["auth", "logout"])).data).toEqual({ revoked: false, cleared: true });
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: GRAPH });
  expect(graph.requests).toHaveLength(sent);
});
