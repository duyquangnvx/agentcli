import { expect, test } from "vitest";

import { oauth } from "../../src/auth/index.ts";

const secure = {
  tokenEndpoint: "https://id.example.com/token",
  deviceAuthorizationEndpoint: "https://id.example.com/device",
  revocationEndpoint: "https://id.example.com/revoke",
};

test.each([
  ["tokenEndpoint", "http://id.example.com/token"],
  ["deviceAuthorizationEndpoint", "http://localhost:8080/device"],
  ["revocationEndpoint", "http://127.0.0.1/revoke"],
  ["tokenEndpoint", "not a url"],
])("oauth() rejects a %s of %s, which is not an https URL", (field, url) => {
  expect(() =>
    oauth({ clientId: "c", metadata: { ...secure, [field]: url }, tokenEnv: "T" }),
  ).toThrow(`oauth: metadata.${field} must be an https:// URL.`);
});

test("oauth() accepts https endpoints, with or without revocationEndpoint", () => {
  expect(() => oauth({ clientId: "c", metadata: secure, tokenEnv: "T" })).not.toThrow();
  const { revocationEndpoint: _, ...withoutRevocation } = secure;
  expect(() => oauth({ clientId: "c", metadata: withoutRevocation, tokenEnv: "T" })).not.toThrow();
});
