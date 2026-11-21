import { oauth } from "@duyquangnvx/agentcli-auth";

/** The GitHub App's client ID: public by design in the device flow. A placeholder until the App is registered. */
export const GITHUB_APP_CLIENT_ID = "Iv23li-placeholder-client-id";

export const GITHUB_TOKEN_ENV = "GITHUB_TOKEN";

// GitHub has no RFC 7009 revocation endpoint, so `logout` only clears the stored sign-in.
export const { login, logout, status, auth } = oauth({
  clientId: GITHUB_APP_CLIENT_ID,
  metadata: {
    deviceAuthorizationEndpoint: "https://github.com/login/device/code",
    tokenEndpoint: "https://github.com/login/oauth/access_token",
  },
  tokenEnv: GITHUB_TOKEN_ENV,
});
