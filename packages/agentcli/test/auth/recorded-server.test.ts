import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { type DeviceGrant, oauth } from "@duyquangnvx/agentcli/auth";
import { expect, test } from "vitest";
import { z } from "zod";

import { authDir, cli, EPOCH_MS, noServer, PROD, PROD_ENDPOINTS, scratch } from "./fixture.ts";

const OTHER = "https://id.other.example.com";

const FlowData = z.object({ code: z.string().min(1) });
const TokenData = z.object({});

const withoutEndpoints: DeviceGrant<z.infer<typeof FlowData>, z.infer<typeof TokenData>> = {
  kind: "device",
  server: PROD,
  flowData: FlowData,
  tokenData: TokenData,
  start: async (call) => {
    throw call.invalid();
  },
  poll: async (call) => {
    throw call.invalid();
  },
};

const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () => withoutEndpoints,
  tokenEnv: "ACME_TOKEN",
  tokenStore: "file",
});

const plain = createCli({
  name: "acme",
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

const write = async (home: string, name: string, contents: unknown): Promise<void> => {
  await mkdir(authDir(home), { recursive: true });
  await writeFile(join(authDir(home), name), JSON.stringify(contents));
};

test.each([
  [
    "tokens.json",
    { server: OTHER, id: "set-1", accessToken: "secret-access-1", afterRejection: false, data: {} },
  ],
  [
    "device.json",
    {
      server: OTHER,
      id: "flow-1",
      userCode: "USER-1",
      verificationUri: `${OTHER}/activate`,
      expiresAt: EPOCH_MS + 900_000,
      interval: 5,
      data: { code: "secret-code-1" },
    },
  ],
])(
  "a %s recorded for another server is a damaged store, whatever the Device Grant's data holds",
  async (name, contents) => {
    const home = await scratch();
    await write(home, name, contents);
    const server = noServer();
    const options = { env: { XDG_CONFIG_HOME: home }, fetch: server.fetch };
    const command = name === "tokens.json" ? ["token"] : ["auth", "login"];
    const r = await plain.run(command, options);
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
    expect(r.stdout + r.stderr).not.toContain("secret-");
    expect(server.requests).toEqual([]);
    expect((await plain.run(["auth", "logout"], options)).data).toEqual({
      revoked: false,
      cleared: true,
    });
  },
);

test("a tokens.json written before the store recorded its server is a damaged store, with a hint running logout", async () => {
  const home = await scratch();
  await write(home, "tokens.json", {
    id: "set-1",
    accessToken: "secret-access-1",
    afterRejection: false,
    endpoints: PROD_ENDPOINTS,
  });
  const r = await cli.run(["token"], { env: { XDG_CONFIG_HOME: home } });
  expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNREADABLE"]);
  expect(r.error?.hint).toContain("Run: acme auth logout");
  expect(r.stdout + r.stderr).not.toContain("secret-");
});
