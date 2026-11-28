import { CliError } from "@duyquangnvx/agentcli";
import { type ProviderCall, rfc8252 } from "@duyquangnvx/agentcli/auth";
import { describe, expect, it } from "vitest";

import { formOf, urlOf } from "../fetch-input.ts";

const metadata = {
  authorizationEndpoint: "https://accounts.example.com/authorize",
  tokenEndpoint: "https://id.example.com/token",
  revocationEndpoint: "https://id.example.com/revoke",
};

interface Sent {
  readonly url: string;
  readonly body: Readonly<Record<string, string>>;
}

const callAnswering = (status: number, body: unknown) => {
  const sent: Sent[] = [];
  const call: ProviderCall = {
    fetch: async (input, init) => {
      sent.push({ url: urlOf(input), body: Object.fromEntries(formOf(init?.body)) });
      return new Response(JSON.stringify(body), { status });
    },
    invalid: (problem) =>
      new CliError("AUTH_PROVIDER_INVALID", "invalid", {
        details: problem?.error,
        hint: problem?.hint,
      }),
    unavailable: () => new CliError("UNAVAILABLE", "unavailable"),
  };
  return { call, sent };
};

const grant = rfc8252({ clientId: "desktop", clientSecret: "shipped", metadata });
const tokens = {
  tokenEndpoint: metadata.tokenEndpoint,
  revocationEndpoint: metadata.revocationEndpoint,
};

describe("rfc8252", () => {
  it("throws when an endpoint is not https", () => {
    expect(() =>
      rfc8252({
        clientId: "desktop",
        metadata: { ...metadata, tokenEndpoint: "http://id.example.com/token" },
      }),
    ).toThrow("rfc8252: metadata's tokenEndpoint must be an https:// URL");
  });

  it("throws when authorizationParameters names a parameter it sends itself", () => {
    expect(() =>
      rfc8252({ clientId: "desktop", metadata, authorizationParameters: { state: "fixed" } }),
    ).toThrow("authorizationParameters names state");
  });

  it("is keyed by the token endpoint's origin", () => {
    expect(grant.server).toBe("https://id.example.com");
  });

  it("refreshes with the client secret in the body, and reads invalid_grant as a refresh token no longer taken", async () => {
    const { call, sent } = callAnswering(400, { error: "invalid_grant" });
    const answer = await grant.refresh?.(call, {
      id: "1",
      accessToken: "a",
      refreshToken: "r",
      afterRejection: false,
      data: tokens,
    });
    expect(answer).toEqual({ kind: "invalid-grant" });
    expect(sent[0]?.body).toEqual({
      grant_type: "refresh_token",
      refresh_token: "r",
      client_id: "desktop",
      client_secret: "shipped",
    });
  });

  it("fails an exchange the provider refuses with invalid_client with a hint on the client's setup", async () => {
    const { call } = callAnswering(401, { error: "invalid_client" });
    const exchange = grant.exchange(call, {
      code: "c",
      codeVerifier: "v",
      redirectUri: "http://127.0.0.1:1",
    });
    await expect(exchange).rejects.toMatchObject({
      code: "AUTH_PROVIDER_INVALID",
      hint: expect.stringContaining("installed or desktop app"),
    });
  });

  it("revokes the refresh token at the recorded revocation endpoint", async () => {
    const { call, sent } = callAnswering(200, {});
    const revoke = grant.revocation?.({
      id: "1",
      accessToken: "a",
      refreshToken: "r",
      afterRejection: false,
      data: tokens,
    });
    await revoke?.(call);
    expect(sent[0]).toEqual({
      url: metadata.revocationEndpoint,
      body: {
        token: "r",
        token_type_hint: "refresh_token",
        client_id: "desktop",
        client_secret: "shipped",
      },
    });
  });
});
