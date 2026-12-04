import { deviceGrant } from "@duyquangnvx/agentcli/auth";
import { describe, expect, it } from "vitest";

import { callAnswering } from "./answering-call.ts";

const metadata = {
  deviceAuthorizationEndpoint: "https://id.example.com/device",
  tokenEndpoint: "https://id.example.com/token",
  revocationEndpoint: "https://id.example.com/revoke",
};

const grant = deviceGrant({
  clientId: "device",
  scope: "repo",
  metadata,
  deviceAuthorizationParameters: { device_name: "laptop" },
});
const flowData = { deviceCode: "dc", tokenEndpoint: metadata.tokenEndpoint };

describe("deviceGrant deviceAuthorizationParameters", () => {
  it("are sent with the device authorization request", async () => {
    const { call, sent } = callAnswering(200, {
      device_code: "dc",
      user_code: "ABCD-EFGH",
      verification_uri: "https://id.example.com/activate",
      expires_in: 900,
    });
    await grant.start(call);
    expect(sent).toEqual([
      {
        url: metadata.deviceAuthorizationEndpoint,
        body: { client_id: "device", scope: "repo", device_name: "laptop" },
      },
    ]);
  });

  it("are not sent when polling for the token", async () => {
    const { call, sent } = callAnswering(400, { error: "authorization_pending" });
    await grant.poll(
      call,
      {
        id: "1",
        userCode: "ABCD-EFGH",
        verificationUri: "https://id.example.com/activate",
        expiresAt: 0,
        interval: 5,
        data: flowData,
      },
      1000,
    );
    expect(sent.map(({ body }) => body)).toEqual([
      {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: "dc",
        client_id: "device",
      },
    ]);
  });

  it("are not sent when refreshing", async () => {
    const { call, sent } = callAnswering(400, { error: "invalid_grant" });
    await grant.refresh?.(call, {
      id: "1",
      accessToken: "a",
      refreshToken: "r",
      afterRejection: false,
      data: { tokenEndpoint: metadata.tokenEndpoint },
    });
    expect(sent.map(({ body }) => body)).toEqual([
      { grant_type: "refresh_token", refresh_token: "r", client_id: "device" },
    ]);
  });

  it("are not sent when revoking", async () => {
    const { call, sent } = callAnswering(200, {});
    await grant.revocation?.({
      id: "1",
      accessToken: "a",
      refreshToken: "r",
      afterRejection: false,
      data: {
        tokenEndpoint: metadata.tokenEndpoint,
        revocationEndpoint: metadata.revocationEndpoint,
      },
    })?.(call);
    expect(sent).toEqual([
      {
        url: metadata.revocationEndpoint,
        body: { token: "r", token_type_hint: "refresh_token", client_id: "device" },
      },
    ]);
  });

  it("throws when they name client_id, which the grant sends itself", () => {
    expect(() =>
      deviceGrant({
        clientId: "device",
        metadata,
        deviceAuthorizationParameters: { client_id: "x" },
      }),
    ).toThrow(
      "deviceGrant: deviceAuthorizationParameters names client_id, which the grant sends itself; remove it.",
    );
  });

  it("throws when they name scope, even with no scope set", () => {
    expect(() =>
      deviceGrant({ clientId: "device", metadata, deviceAuthorizationParameters: { scope: "x" } }),
    ).toThrow(
      "deviceGrant: deviceAuthorizationParameters names scope, which the grant sends itself; remove it.",
    );
  });
});
