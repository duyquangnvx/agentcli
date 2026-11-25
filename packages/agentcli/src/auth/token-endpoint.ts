import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { CliError, Clock, CtxFetch } from "../index.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { CLIENT_SETUP_HINT } from "./errors.ts";
import { BEARER_TOKEN, MAX_DATE_MS, type TokenEndpoints, type TokenSet } from "./store.ts";

const MS_PER_S = 1000;

export interface ProviderCall {
  readonly fetch: CtxFetch;
  readonly clock: Clock;
  /** The error for an answer that cannot be used, with its OAuth error code when it is a registered one, and a fixed hint when one fits. */
  readonly invalid: (oauthError: string | undefined, hint?: string) => CliError;
}

const TokenAnswer = z.object({
  access_token: z.string().regex(BEARER_TOKEN),
  token_type: z.string().min(1),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
});

const ErrorAnswer = z.object({ error: z.string() });
// GitHub answers its OAuth errors with 200 where RFC 6749 §5.2 says 400; a token answer never lacks `access_token`.
const ErrorAnswerWith200 = z.object({ error: z.string(), access_token: z.never().optional() });

// The registered OAuth error codes (RFC 6749 §4.1.2.1 and §5.2, RFC 8628 §3.5); any other text is the provider's own and may hold a secret, such as the device code.
const REGISTERED_ERRORS = new Set([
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
const ALIASES: ReadonlyMap<string, string> = new Map([
  ["bad_refresh_token", "invalid_grant"],
  ["token_expired", "expired_token"],
  ["incorrect_device_code", "expired_token"],
  ["bad_verification_code", "expired_token"],
]);

// GitHub's codes for a client that cannot use the device flow: a wrong client ID, or Device Flow not enabled on the app.
const CLIENT_SETUP_ERRORS = new Set(["device_flow_disabled", "incorrect_client_credentials"]);

// RFC 6750: the only token type this package sends, as `Authorization: Bearer`; the type is case-insensitive (RFC 6749 §5.1).
const BEARER = "bearer";

const OK = 200;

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

/** The answer's body as JSON, its OAuth error code (an alias read as the code it stands for), or a failure naming neither. */
export const read = async (
  call: ProviderCall,
  response: Response,
): Promise<
  { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly error: string }
> => {
  const body = jsonOrUndefined(await response.text());
  const parsed = (response.status === OK ? ErrorAnswerWith200 : ErrorAnswer).safeParse(body);
  if (parsed.success) {
    return { ok: false, error: ALIASES.get(parsed.data.error) ?? parsed.data.error };
  }
  if (response.status === OK) return { ok: true, body };
  throw call.invalid(undefined);
};

export const unruled = (call: ProviderCall, error: string): CliError => {
  if (CLIENT_SETUP_ERRORS.has(error)) return call.invalid(undefined, CLIENT_SETUP_HINT);
  return call.invalid(REGISTERED_ERRORS.has(error) ? error : undefined);
};

/** The epoch milliseconds `seconds` from now, which must fit a Date as the store requires. */
export const timeIn = (call: ProviderCall, seconds: number): number => {
  const at = Math.round(call.clock.now() + seconds * MS_PER_S);
  if (!Number.isFinite(at) || Math.abs(at) > MAX_DATE_MS) throw call.invalid(undefined);
  return at;
};

/** The Token Set a 200 from the token endpoint holds (RFC 6749 §5.1), with `refreshToken` when it sent none. */
export const tokenSetOf = (
  call: ProviderCall,
  body: unknown,
  {
    refreshToken,
    afterRejection,
    endpoints,
  }: Pick<TokenSet, "refreshToken" | "afterRejection" | "endpoints">,
): TokenSet => {
  const parsed = TokenAnswer.safeParse(body);
  if (!parsed.success || parsed.data.token_type.toLowerCase() !== BEARER) {
    throw call.invalid(undefined);
  }
  const set = parsed.data;
  const kept = set.refresh_token ?? refreshToken;
  return {
    id: randomUUID(),
    accessToken: set.access_token,
    issuedAt: Math.round(call.clock.now()),
    ...(set.expires_in === undefined ? {} : { expiresAt: timeIn(call, set.expires_in) }),
    ...(kept === undefined ? {} : { refreshToken: kept }),
    afterRejection,
    endpoints,
  };
};

const REFRESH_GRANT = "refresh_token";

// GitHub answers a refresh token already rotated away with `incorrect_client_credentials`, not `invalid_grant` (measured 2026-11-22).
const DEAD_REFRESH_TOKEN = new Set(["invalid_grant", "incorrect_client_credentials"]);

export interface RefreshClient {
  readonly clientId: string;
  readonly endpoints: TokenEndpoints;
}

/** What a refresh answered: a new set, or `invalid_grant`, a refresh token the provider no longer takes (RFC 6749 §5.2). */
export type RefreshAnswer =
  | { readonly kind: "refreshed"; readonly set: TokenSet }
  | { readonly kind: "invalid-grant" };

/** Sends `refreshToken` for a new set (RFC 6749 §6), which keeps it when the answer carries none. */
export async function refreshTokenSet(
  call: ProviderCall,
  client: RefreshClient,
  refreshToken: string,
  afterRejection: boolean,
): Promise<RefreshAnswer> {
  const answer = await read(
    call,
    await post(
      call.fetch,
      client.endpoints.tokenEndpoint,
      form({ grant_type: REFRESH_GRANT, refresh_token: refreshToken, client_id: client.clientId }),
    ),
  );
  if (answer.ok) {
    return {
      kind: "refreshed",
      set: tokenSetOf(call, answer.body, {
        refreshToken,
        afterRejection,
        endpoints: client.endpoints,
      }),
    };
  }
  if (DEAD_REFRESH_TOKEN.has(answer.error)) return { kind: "invalid-grant" };
  throw unruled(call, answer.error);
}
