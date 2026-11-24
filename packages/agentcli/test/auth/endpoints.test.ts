import { expect, test } from "vitest";
import { z } from "zod";

import { type OAuthMetadata, oauth } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { CLI_NAME, EPOCH_MS, fakeClock, scratch, storeTokens } from "./fixture.ts";
import { DEVICE_ENDPOINT, fakeProvider, TOKEN_ENDPOINT } from "./provider.ts";

test("login and refresh use the endpoints oauth() checked, even when metadata is changed afterwards", async () => {
  const metadata: { -readonly [K in keyof OAuthMetadata]: OAuthMetadata[K] } = {
    tokenEndpoint: TOKEN_ENDPOINT,
    deviceAuthorizationEndpoint: DEVICE_ENDPOINT,
  };
  const { login, auth } = oauth({ clientId: "acme-cli", metadata, tokenEnv: "ACME_TOKEN" });
  metadata.tokenEndpoint = "http://id.example.com/token";
  metadata.deviceAuthorizationEndpoint = "http://id.example.com/device";
  const cli = createCli({
    name: CLI_NAME,
    version: "1.0.0",
    commands: {
      login,
      token: defineCommand({
        description: "Return the token.",
        input: z.object({}),
        uses: { auth },
        run: async (_input, ctx) => ({ token: await ctx.auth.token() }),
      }),
    },
  });
  const home = await scratch();
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const options = { env: { XDG_CONFIG_HOME: home }, fetch: provider.fetch, clock: time.clock };
  await storeTokens(home, {
    id: "set-1",
    accessToken: "secret-access-old",
    refreshToken: "secret-refresh-old",
    expiresAt: EPOCH_MS + 10_000,
    afterRejection: false,
  });
  expect((await cli.run(["token"], options)).exitCode).toBe(0);
  const fresh = await scratch();
  await cli.run(["login"], { ...options, env: { XDG_CONFIG_HOME: fresh } });
  expect(provider.requests.map((each) => each.url)).toEqual([TOKEN_ENDPOINT, DEVICE_ENDPOINT]);
});
