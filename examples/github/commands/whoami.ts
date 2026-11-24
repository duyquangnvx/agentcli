import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { auth } from "../github.ts";

const USER_URL = "https://api.github.com/user";
const API_VERSION = "2022-11-28";
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const MS_PER_S = 1000;

const nullIfNotJson = (error: unknown): null => {
  if (error instanceof SyntaxError) return null;
  throw error;
};

// GitHub sends a spent rate limit as a 403 or a 429 with `x-ratelimit-remaining: 0`, and when it resets as epoch seconds.
const isRateLimit = (response: Response): boolean =>
  response.headers.get("x-ratelimit-remaining") === "0";

const resetOf = (response: Response): string | undefined => {
  const reset = response.headers.get("x-ratelimit-reset") ?? "";
  if (!/^\d+$/.test(reset)) return undefined;
  const at = new Date(Number(reset) * MS_PER_S);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
};

const User = z.object({
  login: z.string().describe("The GitHub username"),
  id: z.number().describe("The account's numeric id"),
  name: z.string().nullable().describe("The display name, null when the account has none"),
});

export const whoami = defineCommand({
  description: "Show the GitHub account gh-agent is signed in as.",
  input: z.object({}),
  output: User,
  uses: { auth },
  errors: {
    GITHUB_FORBIDDEN: {
      exit: "permission",
      description:
        "GitHub refused the call (403) for a reason other than a rate limit, such as a permission the GitHub App lacks.",
    },
    GITHUB_RATE_LIMITED: {
      exit: "retryable",
      description:
        "GitHub's rate limit for this account is spent; details.retryAt says when it resets, when GitHub sent it.",
    },
    GITHUB_INVALID: {
      exit: "failure",
      description: "GitHub answered with a status or body gh-agent cannot use.",
    },
  },
  run: async (_input, ctx) => {
    const token = await ctx.auth.token();
    const response = await ctx.fetch(USER_URL, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": API_VERSION,
      },
    });
    if (response.status === UNAUTHORIZED) throw await ctx.auth.rejected(token);
    if (response.status === FORBIDDEN) {
      if (isRateLimit(response)) {
        const retryAt = resetOf(response);
        throw ctx.fail("GITHUB_RATE_LIMITED", "GitHub's rate limit for this account is spent.", {
          hint: retryAt
            ? `Re-run the same command after ${retryAt}.`
            : "Re-run the same command later.",
          ...(retryAt ? { details: { retryAt } } : {}),
        });
      }
      throw ctx.fail("GITHUB_FORBIDDEN", "GitHub refused to show the signed-in account.");
    }
    const user = response.ok
      ? User.safeParse(await response.json().catch(nullIfNotJson))
      : undefined;
    if (!user?.success) {
      throw ctx.fail("GITHUB_INVALID", `GitHub answered GET /user with ${response.status}.`);
    }
    return user.data;
  },
});
