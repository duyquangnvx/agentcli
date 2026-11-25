import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { type OAuthMetadata, oauth } from "../../src/auth/index.ts";
import { ConfigDirEnv, createCli, defineCommand } from "../../src/index.ts";
import { CLI_NAME, EPOCH_MS, fakeClock, scratch, storeTokens } from "./fixture.ts";
import { DEVICE_ENDPOINT, fakeProvider, TOKEN_ENDPOINT } from "./provider.ts";

const { login, logout, status, auth } = oauth({
  clientId: "acme-cli",
  env: z.object({
    ACME_STAGE: z
      .enum(["prod", "staging"])
      .default("prod")
      .transform((stage) => ({ stage, origin: stage === "prod" ? "https://id.example.com" : "" }))
      .describe("The stage to sign in to"),
    ACME_REGION: z.string().describe("The region, required"),
  }),
  metadata: ({ ACME_STAGE }): OAuthMetadata => ({
    tokenEndpoint: `${ACME_STAGE.origin}/token`,
    deviceAuthorizationEndpoint: `${ACME_STAGE.origin}/device`,
  }),
  tokenEnv: "ACME_TOKEN",
});

const whereami = defineCommand({
  description: "Return the values of oauth()'s env that ctx.auth carries.",
  input: z.object({}),
  uses: { auth },
  run: (_input, ctx) => ({
    stage: ctx.auth.env.ACME_STAGE.stage,
    region: ctx.auth.env.ACME_REGION,
  }),
});

const cli = createCli({
  name: CLI_NAME,
  version: "1.0.0",
  commands: { login, logout, status, whereami },
});

test("metadata gets env's values as parsed, defaults and transforms applied, and login and refresh go to the endpoints it gives", async () => {
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const options = {
    env: { XDG_CONFIG_HOME: home, ACME_REGION: "eu" },
    fetch: provider.fetch,
    clock: time.clock,
  };
  await storeTokens(home, {
    id: "set-1",
    accessToken: "secret-access-old",
    refreshToken: "secret-refresh-old",
    expiresAt: EPOCH_MS + 10_000,
    afterRejection: false,
  });
  expect((await cli.run(["whereami"], options)).data).toEqual({ stage: "prod", region: "eu" });
  const fresh = await scratch();
  await cli.run(["login"], { ...options, env: { ...options.env, XDG_CONFIG_HOME: fresh } });
  expect(provider.requests.map((each) => each.url)).toEqual([TOKEN_ENDPOINT, DEVICE_ENDPOINT]);
});

test("ctx.auth carries env's values also when the token comes from tokenEnv", async () => {
  const r = await cli.run(["whereami"], {
    env: { XDG_CONFIG_HOME: await scratch(), ACME_REGION: "us", ACME_TOKEN: "pat-1" },
  });
  expect(r.data).toEqual({ stage: "prod", region: "us" });
});

test("a variable env requires that is unset fails MISSING_ENV on login, logout, status and each command using auth", async () => {
  for (const command of ["login", "logout", "status", "whereami"]) {
    const r = await cli.run([command], { env: { XDG_CONFIG_HOME: await scratch() } });
    expect([command, r.exitCode, r.error?.code]).toEqual([command, 2, "MISSING_ENV"]);
    expect(r.error?.message).toContain("ACME_REGION");
  }
});

test("--schema of login, logout, status and each command using auth lists env's variables", async () => {
  for (const command of ["login", "logout", "status", "whereami"]) {
    const schema = (await cli.run([command, "--schema"])).data;
    expect(schema).toMatchObject({
      env: { properties: { ACME_STAGE: {}, ACME_REGION: { type: "string" } } },
    });
  }
});

test("login, status and a command using auth use one store when oauth()'s env also reads XDG_CONFIG_HOME and transforms it", async () => {
  const normalizing = oauth({
    clientId: "acme-cli",
    env: ConfigDirEnv.overwrite((env) => ({
      ...env,
      XDG_CONFIG_HOME:
        env.XDG_CONFIG_HOME === undefined ? undefined : join(env.XDG_CONFIG_HOME, "normalized"),
    })),
    metadata: () => ({
      tokenEndpoint: TOKEN_ENDPOINT,
      deviceAuthorizationEndpoint: DEVICE_ENDPOINT,
    }),
    tokenEnv: "ACME_TOKEN",
  });
  const normalizingCli = createCli({
    name: CLI_NAME,
    version: "1.0.0",
    commands: {
      login: normalizing.login,
      status: normalizing.status,
      token: defineCommand({
        description: "Return the token.",
        input: z.object({}),
        uses: { auth: normalizing.auth },
        run: async (_input, ctx) => ({ token: await ctx.auth.token() }),
      }),
    },
  });
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const options = {
    env: { XDG_CONFIG_HOME: await scratch() },
    fetch: provider.fetch,
    clock: time.clock,
  };
  await normalizingCli.run(["login"], options);
  provider.approve();
  expect((await normalizingCli.run(["login"], options)).data).toEqual({ state: "signed-in" });
  expect((await normalizingCli.run(["status"], options)).data).toMatchObject({ signedIn: true });
  expect((await normalizingCli.run(["token"], options)).data).toEqual({ token: "secret-access-1" });
});
