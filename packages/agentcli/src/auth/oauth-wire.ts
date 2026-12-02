import { z } from "zod";

import { CliError, type CtxFetch } from "../index.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { agreeing } from "../internal/sentence.ts";
import type { IssuedTokens, ProviderCall, TokenSet } from "./grant.ts";

const OK = 200;
const BEARER = "bearer";

// The registered OAuth error codes (RFC 6749 §4.1.2.1 and §5.2, RFC 8628 §3.5); any other text is the provider's own and may hold a secret, such as the device code.
export const REGISTERED_ERRORS: ReadonlySet<string> = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "access_denied",
  "unsupported_response_type",
  "server_error",
  "temporarily_unavailable",
  "authorization_pending",
  "slow_down",
  "expired_token",
]);

// Codes GitHub documents in place of a registered one (docs read 2026-11-21), each read as the code it stands for.
const GITHUB_ALIASES: ReadonlyMap<string, string> = new Map([
  ["bad_refresh_token", "invalid_grant"],
  ["token_expired", "expired_token"],
  ["incorrect_device_code", "expired_token"],
  ["bad_verification_code", "expired_token"],
]);

const TokenAnswer = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number().optional(),
  refresh_token: z.string().optional(),
  scope: z.string().optional(),
});

const ErrorAnswer = z.object({ error: z.string() });
// GitHub answers its OAuth errors with 200 where RFC 6749 §5.2 says 400; a token answer never lacks `access_token`.
const ErrorAnswerWith200 = z.object({ error: z.string(), access_token: z.never().optional() });

export const assertNoOwnParameters = (
  option: string,
  extra: Readonly<Record<string, string>>,
  own: ReadonlySet<string>,
): void => {
  const taken = Object.keys(extra).filter((name) => own.has(name));
  if (taken.length > 0) {
    throw new Error(
      `${option} names ${taken.join(", ")}, which the grant sends itself; remove ${agreeing(taken, "it", "them")}.`,
    );
  }
};

export const form = (fields: Readonly<Record<string, string | undefined>>): URLSearchParams =>
  new URLSearchParams(
    Object.entries(fields).flatMap(([name, value]): [string, string][] =>
      value === undefined ? [] : [[name, value]],
    ),
  );

export const post = (
  fetch: CtxFetch,
  url: string,
  body: URLSearchParams,
  timeoutMs?: number,
): Promise<Response> =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

export type Read =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly error: string };

export const read = async (call: ProviderCall, response: Response): Promise<Read> => {
  const body = jsonOrUndefined(await response.text());
  const parsed = (response.status === OK ? ErrorAnswerWith200 : ErrorAnswer).safeParse(body);
  if (parsed.success) {
    return { ok: false, error: GITHUB_ALIASES.get(parsed.data.error) ?? parsed.data.error };
  }
  if (response.status === OK) return { ok: true, body };
  throw call.invalid();
};

/** `AUTH_PROVIDER_INVALID` for an OAuth error the Grant has no rule for, naming it only when it is a registered code. */
export const registeredOnly = (call: ProviderCall, error: string): CliError =>
  call.invalid(REGISTERED_ERRORS.has(error) ? { error } : undefined);

export const tokensOf = <T>(call: ProviderCall, body: unknown, data: T): IssuedTokens<T> => {
  const parsed = TokenAnswer.safeParse(body);
  if (!parsed.success || parsed.data.token_type.toLowerCase() !== BEARER) throw call.invalid();
  const answer = parsed.data;
  return {
    accessToken: answer.access_token,
    ...(answer.expires_in === undefined ? {} : { expiresIn: answer.expires_in }),
    ...(answer.refresh_token === undefined ? {} : { refreshToken: answer.refresh_token }),
    ...(answer.scope === undefined ? {} : { scope: answer.scope }),
    data,
  };
};

/** RFC 7009 revocation of `set`'s refresh token, or its access token when it has none, with the client's own fields. */
export const revocationAt =
  <T>(endpoint: string, set: TokenSet<T>, client: Readonly<Record<string, string | undefined>>) =>
  async (call: ProviderCall): Promise<void> => {
    const [token, hint] =
      set.refreshToken === undefined
        ? [set.accessToken, "access_token"]
        : [set.refreshToken, "refresh_token"];
    const response = await post(
      call.fetch,
      endpoint,
      form({ token, token_type_hint: hint, ...client }),
    );
    if (response.status !== OK) {
      throw new CliError(
        "AUTH_PROVIDER_INVALID",
        `The revocation endpoint answered ${response.status}.`,
      );
    }
  };
