import { CliError } from "@duyquangnvx/agentcli";
import { type ProviderCall, rfc8628 } from "@duyquangnvx/agentcli/auth";
import { describe, expect, it } from "vitest";

import { formOf, urlOf } from "../fetch-input.ts";

const metadata = {
  deviceAuthorizationEndpoint: "https://id.example.com/device",
  tokenEndpoint: "https://id.example.com/token",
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
    invalid: () => new CliError("AUTH_PROVIDER_INVALID", "invalid"),
    unavailable: () => new CliError("UNAVAILABLE", "unavailable"),
  };
  return { call, sent };
};

const grant = rfc8628({
  clientId: "device",
  scope: "repo",
  metadata,
  deviceAuthorizationParameters: { device_name: "laptop" },
});
const flowData = { deviceCode: "dc", tokenEndpoint: metadata.tokenEndpoint };

describe("rfc8628 deviceAuthorizationParameters", () => {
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

  it("throws when they name client_id, which the grant sends itself", () => {
    expect(() =>
      rfc8628({ clientId: "device", metadata, deviceAuthorizationParameters: { client_id: "x" } }),
    ).toThrow(
      "rfc8628: deviceAuthorizationParameters names client_id, which the grant sends itself; remove it.",
    );
  });

  it("throws when they name scope, even with no scope set", () => {
    expect(() =>
      rfc8628({ clientId: "device", metadata, deviceAuthorizationParameters: { scope: "x" } }),
    ).toThrow(
      "rfc8628: deviceAuthorizationParameters names scope, which the grant sends itself; remove it.",
    );
  });
});
