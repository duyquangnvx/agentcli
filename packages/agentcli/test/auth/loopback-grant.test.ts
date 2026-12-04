import { loopbackGrant } from "@duyquangnvx/agentcli/auth";
import { describe, expect, it } from "vitest";

import { callAnswering } from "./answering-call.ts";

const metadata = {
  authorizationEndpoint: "https://accounts.example.com/authorize",
  tokenEndpoint: "https://id.example.com/token",
  revocationEndpoint: "https://id.example.com/revoke",
};

const grant = loopbackGrant({ clientId: "desktop", clientSecret: "shipped", metadata });
const tokens = {
  tokenEndpoint: metadata.tokenEndpoint,
  revocationEndpoint: metadata.revocationEndpoint,
};

describe("loopbackGrant", () => {
  it("throws when an endpoint is not https", () => {
    expect(() =>
      loopbackGrant({
        clientId: "desktop",
        metadata: { ...metadata, tokenEndpoint: "http://id.example.com/token" },
      }),
    ).toThrow("loopbackGrant: metadata's tokenEndpoint must be an https:// URL");
  });

  it("throws when authorizationParameters names a parameter it sends itself", () => {
    expect(() =>
      loopbackGrant({ clientId: "desktop", metadata, authorizationParameters: { state: "fixed" } }),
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

  it("returns the scope an exchange's token answer granted, as it was sent", async () => {
    const { call } = callAnswering(200, {
      access_token: "a",
      token_type: "Bearer",
      scope: "openid https://www.googleapis.com/auth/youtube.readonly",
    });
    const issued = await grant.exchange(call, {
      code: "c",
      codeVerifier: "v",
      redirectUri: "http://127.0.0.1:1",
    });
    expect(issued.scope).toBe("openid https://www.googleapis.com/auth/youtube.readonly");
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
