import { expect, test } from "vitest";
import { z } from "zod";

import { type DeviceMetadata, oauth, deviceGrant } from "../../src/auth/index.ts";
import { ConfigDirEnv, createCli } from "../../src/index.ts";
import { noServer, scratch } from "./fixture.ts";

const secure = {
  tokenEndpoint: "https://id.example.com/token",
  deviceAuthorizationEndpoint: "https://id.example.com/device",
  revocationEndpoint: "https://id.example.com/revoke",
};

const runWith = async (endpoints: DeviceMetadata) => {
  const { login, logout, status } = oauth({
    env: z.object({}),
    grant: () => deviceGrant({ clientId: "c", metadata: endpoints }),
    tokenEnv: "T",
    tokenStore: "file",
  });
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { login, logout, status } });
  const home = await scratch();
  const server = noServer();
  const results = [];
  for (const command of ["login", "logout", "status"]) {
    results.push(await cli.run([command], { env: { XDG_CONFIG_HOME: home }, fetch: server.fetch }));
  }
  return { results, requests: server.requests };
};

test.each([
  ["tokenEndpoint", "http://id.example.com/token"],
  ["deviceAuthorizationEndpoint", "http://10.0.0.1/device"],
  ["revocationEndpoint", "http://127.0.0.2/revoke"],
  ["tokenEndpoint", "not a url"],
])(
  "a call whose metadata gives a %s of %s, neither https nor http on a loopback host, fails INTERNAL naming it, and sends nothing",
  async (field, url) => {
    const { results, requests } = await runWith({ ...secure, [field]: url });
    for (const r of results) {
      expect([r.exitCode, r.error?.code]).toEqual([1, "INTERNAL"]);
      expect(r.error?.message).toContain(`metadata's ${field} must be an https:// URL`);
    }
    expect(requests).toEqual([]);
  },
);

test.each([
  ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
  ["http://[::1]:8080", "http://[::1]:8080"],
  ["http://localhost", "http://localhost"],
  ["https://id.example.com", "https://id.example.com"],
])("a call accepts endpoints at %s, and status names that server", async (origin, server) => {
  const { results } = await runWith({
    tokenEndpoint: `${origin}/token`,
    deviceAuthorizationEndpoint: `${origin}/device`,
  });
  const [, logout, status] = results;
  expect(logout?.exitCode).toBe(0);
  expect(status?.data).toEqual({ signedIn: false, server });
});

test.each([
  ["http://user:secret-pass@id.example.com/token?key=secret-query", "http://id.example.com"],
  ["https://user:secret-pass@id.example.com/token?key=secret-query", "https://id.example.com"],
])(
  "an endpoint of %s fails INTERNAL naming only its field and origin, never its user name, password or query",
  async (url, origin) => {
    const { results } = await runWith({ ...secure, tokenEndpoint: url });
    const [login] = results;
    expect([login?.exitCode, login?.error?.code]).toEqual([1, "INTERNAL"]);
    expect(login?.error?.message).toContain("tokenEndpoint");
    expect(login?.error?.message).toContain(origin);
    expect(login?.stderr).not.toContain("secret");
  },
);

test("an endpoint that is not a URL fails INTERNAL without quoting it", async () => {
  const { results } = await runWith({ ...secure, tokenEndpoint: "secret-not-a-url" });
  const [login] = results;
  expect(login?.error?.message).toContain("tokenEndpoint");
  expect(login?.stderr).not.toContain("secret");
});

test.each([
  ["HOME", z.object({ HOME: z.string().optional() })],
  ["XDG_CONFIG_HOME", z.object({ XDG_CONFIG_HOME: z.string().optional() })],
  ["HOME, XDG_CONFIG_HOME", ConfigDirEnv],
  ["T", z.object({ T: z.string().optional(), STAGE: z.string().optional() })],
  ["AGENTCLI_TOKEN_STORE", z.object({ AGENTCLI_TOKEN_STORE: z.string().optional() })],
])("oauth() refuses an env that declares %s, which auth reads itself", (name, env) => {
  const grant = () => deviceGrant({ clientId: "c", metadata: secure });
  expect(() => oauth({ env, grant, tokenEnv: "T" })).toThrow(`oauth: env declares ${name}`);
});
