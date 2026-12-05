import { deviceGrant, loopbackGrant } from "@duyquangnvx/agentcli/auth";
import { describe, expect, it } from "vitest";

import { DOCUMENT, fakeIssuer, ISSUER, OIDC_URL, RFC8414_URL } from "./issuer-provider.ts";

const DEVICE_ANSWER = {
  device_code: "dc",
  user_code: "ABCD-EFGH",
  verification_uri: "https://id.example.com/activate",
  expires_in: 900,
};

describe("deviceGrant with an issuer", () => {
  it("starts at the device authorization endpoint the issuer's RFC 8414 metadata names, and records its token and revocation endpoints", async () => {
    const provider = fakeIssuer(undefined, {
      [DOCUMENT.device_authorization_endpoint]: () => Response.json(DEVICE_ANSWER),
    });
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    const started = await grant.start(provider.call);

    expect(provider.sent.map(({ url, method }) => [method, url])).toEqual([
      ["GET", RFC8414_URL],
      ["POST", DOCUMENT.device_authorization_endpoint],
    ]);
    expect(started.data).toEqual({
      deviceCode: "dc",
      tokenEndpoint: DOCUMENT.token_endpoint,
      revocationEndpoint: DOCUMENT.revocation_endpoint,
    });
  });
});

const signedIn = (data: { tokenEndpoint: string; revocationEndpoint?: string }) => ({
  id: "1",
  accessToken: "a",
  refreshToken: "r",
  afterRejection: false,
  data,
});

const RECORDED = {
  tokenEndpoint: DOCUMENT.token_endpoint,
  revocationEndpoint: DOCUMENT.revocation_endpoint,
};

const REFRESHED = () => Response.json({ access_token: "a2", token_type: "Bearer" });

describe("deviceGrant's discovery", () => {
  it("reads the OpenID Connect metadata, appended to the issuer's path, when the RFC 8414 one is not found", async () => {
    const provider = fakeIssuer(
      { [OIDC_URL]: DOCUMENT },
      { [DOCUMENT.device_authorization_endpoint]: () => Response.json(DEVICE_ANSWER) },
    );
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    await grant.start(provider.call);

    expect(provider.sent.map(({ url }) => url)).toEqual([
      RFC8414_URL,
      OIDC_URL,
      DOCUMENT.device_authorization_endpoint,
    ]);
  });

  it.each([
    ["https://id.example.com", "https://id.example.com/.well-known/oauth-authorization-server"],
    [`${ISSUER}/`, RFC8414_URL],
  ])("reads the metadata of %s at %s", async (issuer, metadataUrl) => {
    const provider = fakeIssuer(
      { [metadataUrl]: { ...DOCUMENT, issuer } },
      { [DOCUMENT.device_authorization_endpoint]: () => Response.json(DEVICE_ANSWER) },
    );
    const grant = deviceGrant({ clientId: "device", metadata: { issuer } });

    await grant.start(provider.call);

    expect(provider.sent[0]?.url).toBe(metadataUrl);
  });

  it.each([
    ["names another issuer", { ...DOCUMENT, issuer: `${ISSUER}/` }],
    [
      "has no device authorization endpoint",
      { ...DOCUMENT, device_authorization_endpoint: undefined },
    ],
    [
      "has an endpoint on plain http",
      { ...DOCUMENT, token_endpoint: "http://tokens.example.net/token" },
    ],
  ])(
    "fails login AUTH_PROVIDER_INVALID, sending nothing more, when the metadata %s",
    async (_, document) => {
      const provider = fakeIssuer({ [RFC8414_URL]: document });
      const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

      await expect(grant.start(provider.call)).rejects.toMatchObject({
        code: "AUTH_PROVIDER_INVALID",
        hint: expect.stringContaining(ISSUER),
      });
      expect(provider.sent.map(({ url }) => url)).toEqual([RFC8414_URL]);
    },
  );

  it("fails login UNAVAILABLE when the metadata answers 503", async () => {
    const provider = fakeIssuer({ [RFC8414_URL]: () => new Response("down", { status: 503 }) });
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    await expect(grant.start(provider.call)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("throws when the issuer has a query", () => {
    expect(() =>
      deviceGrant({ clientId: "device", metadata: { issuer: `${ISSUER}?tenant=1` } }),
    ).toThrow("deviceGrant: metadata's issuer must have no query or fragment");
  });

  it("is keyed by the issuer, path included", () => {
    expect(deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } }).server).toBe(ISSUER);
  });

  it("discovers again before a refresh, and refreshes at the recorded token endpoint when the discovered one is the same", async () => {
    const provider = fakeIssuer(undefined, { [DOCUMENT.token_endpoint]: REFRESHED });
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    const answer = await grant.refresh?.(provider.call, signedIn(RECORDED));

    expect(answer?.kind).toBe("refreshed");
    expect(provider.sent.map(({ url }) => url)).toEqual([RFC8414_URL, DOCUMENT.token_endpoint]);
  });

  it("fails a refresh TOKEN_STORE_UNREADABLE, sending the refresh token nowhere, when the recorded endpoints differ from those discovered", async () => {
    const provider = fakeIssuer(undefined, { "https://elsewhere.example/token": REFRESHED });
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    const refresh = grant.refresh?.(
      provider.call,
      signedIn({ ...RECORDED, tokenEndpoint: "https://elsewhere.example/token" }),
    );

    await expect(refresh).rejects.toMatchObject({ code: "TOKEN_STORE_UNREADABLE" });
    expect(provider.sent.map(({ url }) => url)).toEqual([RFC8414_URL]);
  });

  it("fails a refresh UNAVAILABLE when discovery fails, even with metadata a login would call invalid", async () => {
    const provider = fakeIssuer({
      [RFC8414_URL]: { ...DOCUMENT, issuer: "https://other.example" },
    });
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    await expect(grant.refresh?.(provider.call, signedIn(RECORDED))).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(provider.sent.map(({ url }) => url)).toEqual([RFC8414_URL]);
  });

  it("fails resuming a pending flow TOKEN_STORE_UNREADABLE when its recorded endpoints differ from those discovered", async () => {
    const provider = fakeIssuer();
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });
    const flow = {
      id: "1",
      userCode: "ABCD-EFGH",
      verificationUri: DEVICE_ANSWER.verification_uri,
      expiresAt: 0,
      interval: 5,
      data: { ...RECORDED, deviceCode: "dc", tokenEndpoint: "https://elsewhere.example/token" },
    };

    await expect(grant.resume?.(provider.call, flow)).rejects.toMatchObject({
      code: "TOKEN_STORE_UNREADABLE",
    });
    expect(provider.sent.map(({ url }) => url)).toEqual([RFC8414_URL]);
  });

  it("discovers again before a revocation, and revokes nothing when the recorded revocation endpoint differs", async () => {
    const provider = fakeIssuer(undefined, {
      [DOCUMENT.revocation_endpoint]: () => new Response(null, { status: 200 }),
    });
    const grant = deviceGrant({ clientId: "device", metadata: { issuer: ISSUER } });

    await grant.revocation?.(signedIn(RECORDED))?.(provider.call);
    const moved = grant.revocation?.(
      signedIn({ ...RECORDED, revocationEndpoint: "https://elsewhere.example/revoke" }),
    );

    await expect(moved?.(provider.call)).rejects.toMatchObject({
      code: "TOKEN_STORE_UNREADABLE",
    });
    expect(provider.sent.map(({ url }) => url)).toEqual([
      RFC8414_URL,
      DOCUMENT.revocation_endpoint,
      RFC8414_URL,
    ]);
  });
});

const REQUEST = {
  redirectUri: "http://127.0.0.1:1",
  state: "s",
  codeChallenge: "c",
};

const CODE = { code: "c", codeVerifier: "v", redirectUri: REQUEST.redirectUri };

describe("loopbackGrant with an issuer", () => {
  it("sends the browser to the authorization endpoint the issuer's metadata names, and has the redirect's iss checked against the issuer", async () => {
    const provider = fakeIssuer();
    const grant = loopbackGrant({ clientId: "desktop", metadata: { issuer: ISSUER } });

    const authorization = await grant.authorization(provider.call, REQUEST);

    expect(new URL(authorization.url).origin + new URL(authorization.url).pathname).toBe(
      DOCUMENT.authorization_endpoint,
    );
    expect(authorization.responseIssuer).toEqual({ issuer: ISSUER, required: false });
    expect(grant.server).toBe(ISSUER);
  });

  it("requires iss on the redirect when the metadata sets authorization_response_iss_parameter_supported", async () => {
    const provider = fakeIssuer({
      [RFC8414_URL]: { ...DOCUMENT, authorization_response_iss_parameter_supported: true },
    });
    const grant = loopbackGrant({ clientId: "desktop", metadata: { issuer: ISSUER } });

    const authorization = await grant.authorization(provider.call, REQUEST);

    expect(authorization.responseIssuer).toEqual({ issuer: ISSUER, required: true });
  });

  it("exchanges the code at the token endpoint the metadata names, recording it with the revocation endpoint", async () => {
    const provider = fakeIssuer(undefined, {
      [DOCUMENT.token_endpoint]: () => Response.json({ access_token: "a", token_type: "Bearer" }),
    });
    const grant = loopbackGrant({ clientId: "desktop", metadata: { issuer: ISSUER } });

    const issued = await grant.exchange(provider.call, CODE);

    expect(provider.sent.map(({ url }) => url)).toEqual([RFC8414_URL, DOCUMENT.token_endpoint]);
    expect(issued.data).toEqual(RECORDED);
  });

  it("fails login AUTH_PROVIDER_INVALID when the metadata has no authorization endpoint", async () => {
    const provider = fakeIssuer({
      [RFC8414_URL]: { ...DOCUMENT, authorization_endpoint: undefined },
    });
    const grant = loopbackGrant({ clientId: "desktop", metadata: { issuer: ISSUER } });

    await expect(grant.authorization(provider.call, REQUEST)).rejects.toMatchObject({
      code: "AUTH_PROVIDER_INVALID",
      hint: expect.stringContaining("authorization_endpoint"),
    });
  });
});

describe("loopbackGrant with endpoints written by hand", () => {
  const metadata = {
    authorizationEndpoint: "https://id.example.com/authorize",
    tokenEndpoint: "https://id.example.com/token",
  };

  it("discovers nothing, and has iss checked only when the metadata names an issuer", async () => {
    const provider = fakeIssuer();
    const plain = loopbackGrant({ clientId: "desktop", metadata });
    const withIssuer = loopbackGrant({
      clientId: "desktop",
      metadata: {
        ...metadata,
        issuer: "https://id.example.com",
        authorizationResponseIssParameterSupported: true,
      },
    });

    expect((await plain.authorization(provider.call, REQUEST)).responseIssuer).toBeUndefined();
    expect((await withIssuer.authorization(provider.call, REQUEST)).responseIssuer).toEqual({
      issuer: "https://id.example.com",
      required: true,
    });
    expect(withIssuer.server).toBe("https://id.example.com");
    expect(provider.sent).toEqual([]);
  });
});
