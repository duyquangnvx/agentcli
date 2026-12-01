import { defineResource } from "@duyquangnvx/agentcli";
import { oauth, rfc8628 } from "@duyquangnvx/agentcli/auth";
import {
  bearer,
  HTTP_ERRORS,
  httpApi,
  type HttpApiOptions,
  pathOn,
} from "@duyquangnvx/agentcli/http";
import { z } from "zod";

import { githubRest } from "./http-api.ts";

/** The GitHub App's client ID: public by design in the device flow. */
export const GITHUB_APP_CLIENT_ID = "Iv23liiQgt62Id4gZsHg";

const GITHUB_TOKEN_ENV = "GITHUB_TOKEN";

// GitHub has no RFC 7009 revocation endpoint, so `logout` only clears the stored sign-in.
const signIn = oauth({
  env: z.object({}),
  grant: () =>
    rfc8628({
      clientId: GITHUB_APP_CLIENT_ID,
      metadata: {
        deviceAuthorizationEndpoint: "https://github.com/login/device/code",
        tokenEndpoint: "https://github.com/login/oauth/access_token",
      },
    }),
  tokenEnv: GITHUB_TOKEN_ENV,
});

export const { login, logout, status, auth } = signIn;

const API_URL = "https://api.github.com";
export const githubPath = pathOn(API_URL).describe(
  "A path on GitHub's REST API, starting with /, such as /repos/octocat/hello/issues",
);

const API_VERSION = "2022-11-28";
const FORBIDDEN = 403;
const MS_PER_S = 1000;

const resetOf = (response: Response): string | undefined => {
  const reset = response.headers.get("x-ratelimit-reset") ?? "";
  if (!/^\d+$/.test(reset)) return undefined;
  const at = new Date(Number(reset) * MS_PER_S);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
};

/** GitHub's REST API, called as the signed-in account. */
export const github = defineResource({
  uses: { auth: signIn.auth },
  errors: {
    ...HTTP_ERRORS,
    RATE_LIMITED: {
      exit: "retryable",
      description:
        "GitHub's rate limit for this account is spent; details.retryAt says when it resets, when GitHub sent it.",
    },
  },
  create: (ctx) => {
    // GitHub sends a spent primary rate limit as a 403 with `x-ratelimit-remaining: 0`, and when it resets as epoch seconds.
    const rateLimit: NonNullable<HttpApiOptions["refine"]> = async (response) => {
      if (response.status !== FORBIDDEN) return undefined;
      if (response.headers.get("x-ratelimit-remaining") !== "0") return undefined;
      const retryAt = resetOf(response);
      return ctx.fail("RATE_LIMITED", "GitHub's rate limit for this account is spent.", {
        hint: retryAt
          ? `Re-run the same command after ${retryAt}.`
          : "Re-run the same command later.",
        ...(retryAt ? { details: { retryAt } } : {}),
      });
    };
    const api = {
      apiName: "GitHub",
      baseUrl: API_URL,
      headers: { accept: "application/vnd.github+json", "x-github-api-version": API_VERSION },
      fetch: ctx.fetch,
      fail: ctx.fail,
      refine: rateLimit,
    };
    const { request, find } = httpApi({ ...api, credentials: bearer(ctx.auth) });
    const { list } = githubRest({ ...api, tokens: ctx.auth });
    return { request, find, list };
  },
});
