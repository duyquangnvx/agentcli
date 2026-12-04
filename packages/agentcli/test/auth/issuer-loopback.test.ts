import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { loopbackGrant, oauth } from "../../src/auth/index.ts";
import { createCli } from "../../src/index.ts";
import { inProcessLoopback } from "../../src/testkit/in-process-loopback.ts";
import {
  AUTHORIZATION_ENDPOINT,
  CLIENT_ID,
  CLIENT_SECRET,
  CODE_REVOCATION_ENDPOINT,
  CODE_TOKEN_ENDPOINT,
  fakeCodeProvider,
} from "./code-provider.ts";
import { fakeClock, scratch, TOKEN_ENV } from "./fixture.ts";
import { fakeIssuer, ISSUER, type Published, RFC8414_URL } from "./issuer-provider.ts";

const LOGIN = ["auth", "login"];

const DOCUMENT = {
  issuer: ISSUER,
  authorization_endpoint: AUTHORIZATION_ENDPOINT,
  token_endpoint: CODE_TOKEN_ENDPOINT,
  revocation_endpoint: CODE_REVOCATION_ENDPOINT,
};

const { login, logout, status } = oauth({
  env: z.object({}),
  grant: () =>
    loopbackGrant({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      metadata: { issuer: ISSUER },
    }),
  tokenEnv: TOKEN_ENV,
  tokenStore: "file",
});

const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status } },
});

let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
  await stop?.();
  stop = undefined;
});

const setUp = async (document: Published = DOCUMENT) => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeCodeProvider();
  const issuer = fakeIssuer({ [RFC8414_URL]: document }, {}, provider.fetch);
  const env = { XDG_CONFIG_HOME: home };
  const loopback = inProcessLoopback(cli, {
    login: LOGIN,
    env,
    fetch: issuer.fetch,
    clock: time.clock,
  });
  stop = loopback.stopListeners;
  const run = (argv: readonly string[] = LOGIN) =>
    cli.run(argv, { env, fetch: issuer.fetch, clock: time.clock, resources: [loopback.caller] });
  const redirectWith = async (
    authorizationUrl: string,
    iss: string | undefined,
  ): Promise<{ status: number; text: string }> => {
    const redirect = new URL(provider.consent(authorizationUrl));
    if (iss !== undefined) redirect.searchParams.set("iss", iss);
    const response = await fetch(redirect);
    return { status: response.status, text: await response.text() };
  };
  return { run, redirectWith, issuer };
};

const authorizationUrlOf = (data: unknown): string =>
  z.object({ authorizationUrl: z.string() }).parse(data).authorizationUrl;

test("a browser sign-in discovers its endpoints from the issuer, and the redirect naming that issuer in iss signs in to it", async () => {
  const { run, redirectWith } = await setUp();

  const started = await run();
  expect(started.data).toMatchObject({ state: "pending", server: ISSUER });
  const page = await redirectWith(authorizationUrlOf(started.data), ISSUER);
  expect(page.status).toBe(200);

  expect((await run()).data).toEqual({ state: "signed-in", server: ISSUER });
});

test("a redirect whose iss names another issuer is refused as a wrong state is, and the sign-in still waits", async () => {
  const { run, redirectWith } = await setUp();
  const url = authorizationUrlOf((await run()).data);

  const page = await redirectWith(url, "https://evil.example");

  expect(page.status).toBe(400);
  expect(page.text).toContain("does not belong to the sign-in waiting here");
  expect((await redirectWith(url, ISSUER)).status).toBe(200);
  expect((await run()).data).toEqual({ state: "signed-in", server: ISSUER });
});

test("a redirect without iss is refused when the metadata says the issuer sends it, and taken when it does not", async () => {
  const required = await setUp({
    ...DOCUMENT,
    authorization_response_iss_parameter_supported: true,
  });
  const url = authorizationUrlOf((await required.run()).data);
  expect((await required.redirectWith(url, undefined)).status).toBe(400);
  await stop?.();

  const optional = await setUp();
  const optionalUrl = authorizationUrlOf((await optional.run()).data);
  expect((await optional.redirectWith(optionalUrl, undefined)).status).toBe(200);
});

test("login fails AUTH_PROVIDER_INVALID, naming the issuer in its hint, when the issuer publishes no metadata", async () => {
  const { run } = await setUp(() => new Response("not found", { status: 404 }));

  const r = await run();

  expect(r.error?.code).toBe("AUTH_PROVIDER_INVALID");
  expect(r.error?.hint).toContain(ISSUER);
  expect((await run(["auth", "status"])).data).toEqual({ signedIn: false, server: ISSUER });
});
