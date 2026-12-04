import { z } from "zod";

import { CliError, type CtxFetch } from "../index.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { agreeing } from "../internal/sentence.ts";
import type { RecordedEndpoints } from "./endpoints.ts";
import type { IssuedTokens, ProviderCall, RefreshAnswer, TokenSet } from "./grant.ts";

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

const REFRESH_GRANT = "refresh_token";

type Client = Readonly<Record<string, string | undefined>>;

type CheckRecorded = (call: ProviderCall, recorded: RecordedEndpoints) => Promise<void>;

/** A refresh (RFC 6749 §6) at the recorded token endpoint, once `check` passes: an error in `dead` is a refresh token the provider no longer takes, and any other is `unruled`'s. */
export const refreshAt =
  <T extends RecordedEndpoints>(
    check: CheckRecorded,
    client: Client,
    dead: ReadonlySet<string>,
    unruled: (call: ProviderCall, error: string) => CliError,
  ) =>
  async (call: ProviderCall, set: TokenSet<T>): Promise<RefreshAnswer<T>> => {
    await check(call, set.data);
    const answer = await read(
      call,
      await post(
        call.fetch,
        set.data.tokenEndpoint,
        form({ grant_type: REFRESH_GRANT, refresh_token: set.refreshToken, ...client }),
      ),
    );
    if (answer.ok) return { kind: "refreshed", tokens: tokensOf(call, answer.body, set.data) };
    if (dead.has(answer.error)) return { kind: "invalid-grant" };
    throw unruled(call, answer.error);
  };

const revocationAt =
  <T>(endpoint: string, set: TokenSet<T>, client: Client) =>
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

/** A Grant's `revocation`: none for a sign-in that recorded no revocation endpoint, else one that runs `check` before it revokes there. */
export const revocationWith =
  <T extends RecordedEndpoints>(check: CheckRecorded, client: Client) =>
  (set: TokenSet<T>): ((call: ProviderCall) => Promise<void>) | undefined => {
    const endpoint = set.data.revocationEndpoint;
    if (endpoint === undefined) return undefined;
    const revoke = revocationAt(endpoint, set, client);
    return async (call) => {
      await check(call, set.data);
      await revoke(call);
    };
  };
