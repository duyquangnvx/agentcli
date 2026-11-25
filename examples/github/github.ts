import { oauth } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

/** The GitHub App's client ID: public by design in the device flow. */
export const GITHUB_APP_CLIENT_ID = "Iv23liiQgt62Id4gZsHg";

const GITHUB_TOKEN_ENV = "GITHUB_TOKEN";

// GitHub has no RFC 7009 revocation endpoint, so `logout` only clears the stored sign-in.
export const { login, logout, status, auth } = oauth({
  clientId: GITHUB_APP_CLIENT_ID,
  env: z.object({}),
  metadata: () => ({
    deviceAuthorizationEndpoint: "https://github.com/login/device/code",
    tokenEndpoint: "https://github.com/login/oauth/access_token",
  }),
  tokenEnv: GITHUB_TOKEN_ENV,
});
