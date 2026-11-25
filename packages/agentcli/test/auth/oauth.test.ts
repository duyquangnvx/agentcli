import { expect, test } from "vitest";
import { z } from "zod";

import { type OAuthMetadata, oauth } from "../../src/auth/index.ts";
import { createCli } from "../../src/index.ts";
import { noServer, scratch } from "./fixture.ts";

const secure = {
  tokenEndpoint: "https://id.example.com/token",
  deviceAuthorizationEndpoint: "https://id.example.com/device",
  revocationEndpoint: "https://id.example.com/revoke",
};

const runWith = async (endpoints: OAuthMetadata) => {
  const { login, logout, status } = oauth({
    clientId: "c",
    env: z.object({}),
    metadata: () => endpoints,
    tokenEnv: "T",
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
