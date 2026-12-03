import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, rfc8628 } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { fakeClock, PROD, scratch, SERVER_ENV, TOKEN_ENV } from "./fixture.ts";
import { fakeProvider } from "./provider.ts";

const HOST_ENV = "ACME_SEND_HOSTNAME";

const grantCli = (seen: unknown[] = []) => {
  const { login, logout, status, auth } = oauth({
    env: z.object({ [SERVER_ENV]: z.string().default(PROD).describe("The sign-in server") }),
    grantEnv: z.object({
      [HOST_ENV]: z.string().default("cli.local").describe("The hostname sent to the provider"),
    }),
    grant: (env) => {
      seen.push({ grant: env });
      return rfc8628({
        clientId: `acme-cli@${env[HOST_ENV]}`,
        metadata: {
          tokenEndpoint: `${env[SERVER_ENV]}/token`,
          deviceAuthorizationEndpoint: `${env[SERVER_ENV]}/device`,
        },
      });
    },
    serverName: (env) => {
      seen.push({ serverName: env });
      return "prod";
    },
    identify: async (_token, ctx) => {
      seen.push({ identify: ctx.env });
      return { key: "alice", label: "Alice" };
    },
    tokenEnv: TOKEN_ENV,
    tokenStore: "file",
  });
  return createCli({
    name: "acme",
    version: "1.0.0",
    commands: {
      auth: { login, logout, status },
      change: defineCommand({
        description: "Change something.",
        input: z.object({}),
        output: z.object({ planned: z.boolean() }),
        effect: "write",
        uses: { auth },
        plan: () => ({ planned: true }),
        apply: (planned) => planned,
      }),
    },
  });
};

test("SERVER_REQUIRED's hint names the Server Variables, not grantEnv's", async () => {
  const env = { XDG_CONFIG_HOME: await scratch(), [HOST_ENV]: "box-1" };
  const r = await grantCli().run(["change"], { env });
  expect(r.error?.code).toBe("SERVER_REQUIRED");
  expect(r.error?.hint).toContain(SERVER_ENV);
  expect(r.error?.hint).not.toContain(HOST_ENV);
});

test("grant and identify get the values of both env and grantEnv, serverName only env's", async () => {
  const seen: unknown[] = [];
  const both = { [SERVER_ENV]: PROD, [HOST_ENV]: "box-1" };
  const time = fakeClock();
  const provider = fakeProvider(time.clock);
  const call = {
    env: { XDG_CONFIG_HOME: await scratch(), [HOST_ENV]: "box-1" },
    fetch: provider.fetch,
    clock: time.clock,
  };
  const cli = grantCli(seen);
  await cli.run(["auth", "login"], call);
  provider.approve();
  expect((await cli.run(["auth", "login"], call)).data).toMatchObject({ state: "signed-in" });
  expect(seen).toContainEqual({ grant: both });
  expect(seen).toContainEqual({ identify: both });
  expect(seen).toContainEqual({ serverName: { [SERVER_ENV]: PROD } });
});

const singleServer = (grantEnv: z.ZodObject) =>
  oauth({
    env: z.object({}),
    grantEnv,
    grant: () =>
      rfc8628({
        clientId: "acme-cli",
        metadata: { tokenEndpoint: `${PROD}/token`, deviceAuthorizationEndpoint: `${PROD}/device` },
      }),
    tokenEnv: TOKEN_ENV,
    tokenStore: "file",
  });

test("a CLI whose only variables are grantEnv's declares no --server", async () => {
  const { auth } = singleServer(
    z.object({ [HOST_ENV]: z.string().default("cli.local").describe("The hostname sent") }),
  );
  const cli = createCli({
    name: "acme",
    version: "1.0.0",
    commands: {
      change: defineCommand({
        description: "Change something.",
        input: z.object({}),
        output: z.object({ planned: z.boolean() }),
        effect: "write",
        uses: { auth },
        plan: () => ({ planned: true }),
        apply: (planned) => planned,
      }),
    },
  });
  expect((await cli.run(["change", "--help"])).stdout).not.toContain("--server");
  const env = { XDG_CONFIG_HOME: await scratch(), [TOKEN_ENV]: "pat-1" };
  expect((await cli.run(["change"], { env })).data).toEqual({ planned: true });
});

test("a variable in both env and grantEnv, or one auth reads itself in grantEnv, fails oauth", () => {
  const variable = z.string().describe("A variable");
  expect(() =>
    oauth({
      env: z.object({ [SERVER_ENV]: variable }),
      grantEnv: z.object({ [SERVER_ENV]: variable }),
      grant: () =>
        rfc8628({
          clientId: "acme-cli",
          metadata: {
            tokenEndpoint: `${PROD}/token`,
            deviceAuthorizationEndpoint: `${PROD}/device`,
          },
        }),
      tokenEnv: TOKEN_ENV,
    }),
  ).toThrow(
    `oauth: env and grantEnv both declare ${SERVER_ENV}; keep it in env if it picks the server, else in grantEnv.`,
  );
  expect(() => singleServer(z.object({ [TOKEN_ENV]: variable }))).toThrow(
    `oauth: grantEnv declares ${TOKEN_ENV}, which auth reads itself; remove it from grantEnv.`,
  );
});
