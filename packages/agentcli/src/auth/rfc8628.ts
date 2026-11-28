import { z } from "zod";

import { CliError, type CtxFetch } from "../index.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import type { DeviceGrant, IssuedTokens, ProviderCall } from "./grant.ts";
import { assertServerUrl, ServerUrl } from "./server.ts";

/** The provider's endpoints, by their RFC 8414 / RFC 8628 metadata names in camelCase. */
export interface OAuthMetadata {
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/** `clientId` is the OAuth client's public ID, `scope` is sent as is, and `metadata` gives the server's endpoints. */
export interface Rfc8628Options {
  readonly clientId: string;
  readonly scope?: string | undefined;
  readonly metadata: OAuthMetadata;
}

/** The endpoints a sign-in started with, the only ones its device code and tokens are ever sent to. */
export interface Rfc8628Endpoints {
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/** A pending flow's data: its device code and the endpoints it started with. */
export interface Rfc8628Flow extends Rfc8628Endpoints {
  readonly deviceCode: string;
}

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_GRANT = "refresh_token";
const DEFAULT_INTERVAL_S = 5;
const OK = 200;
const BEARER = "bearer";

const CLIENT_SETUP_HINT =
  "Tell the Operator to check the CLI's OAuth client ID and that Device Flow is enabled on its app at the provider.";

// The registered OAuth error codes (RFC 6749 §4.1.2.1 and §5.2, RFC 8628 §3.5); any other text is the provider's own and may hold a secret, such as the device code.
const REGISTERED_ERRORS: ReadonlySet<string> = new Set([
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

const GITHUB_CLIENT_SETUP_ERRORS: ReadonlySet<string> = new Set([
  "device_flow_disabled",
  "incorrect_client_credentials",
]);

// GitHub answers a refresh token already rotated away with `incorrect_client_credentials`, not `invalid_grant` (measured 2026-11-22).
const GITHUB_DEAD_REFRESH_TOKEN: ReadonlySet<string> = new Set([
  "invalid_grant",
  "incorrect_client_credentials",
]);

const DeviceAnswer = z.object({
  device_code: z.string().min(1),
  user_code: z.string(),
  verification_uri: z.string(),
  verification_uri_complete: z.string().optional(),
  expires_in: z.number(),
  interval: z.number().optional(),
});

const TokenAnswer = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number().optional(),
  refresh_token: z.string().optional(),
});

const ErrorAnswer = z.object({ error: z.string() });
// GitHub answers its OAuth errors with 200 where RFC 6749 §5.2 says 400; a token answer never lacks `access_token`.
const ErrorAnswerWith200 = z.object({ error: z.string(), access_token: z.never().optional() });

const form = (fields: Readonly<Record<string, string | undefined>>): URLSearchParams =>
  new URLSearchParams(
    Object.entries(fields).flatMap(([name, value]): [string, string][] =>
      value === undefined ? [] : [[name, value]],
    ),
  );

const post = (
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

type Read =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly error: string };

const read = async (call: ProviderCall, response: Response): Promise<Read> => {
  const body = jsonOrUndefined(await response.text());
  const parsed = (response.status === OK ? ErrorAnswerWith200 : ErrorAnswer).safeParse(body);
  if (parsed.success) {
    return { ok: false, error: GITHUB_ALIASES.get(parsed.data.error) ?? parsed.data.error };
  }
  if (response.status === OK) return { ok: true, body };
  throw call.invalid();
};

const unruled = (call: ProviderCall, error: string): CliError => {
  if (GITHUB_CLIENT_SETUP_ERRORS.has(error)) return call.invalid({ hint: CLIENT_SETUP_HINT });
  return call.invalid(REGISTERED_ERRORS.has(error) ? { error } : undefined);
};

const tokensOf = <T>(call: ProviderCall, body: unknown, data: T): IssuedTokens<T> => {
  const parsed = TokenAnswer.safeParse(body);
  if (!parsed.success || parsed.data.token_type.toLowerCase() !== BEARER) throw call.invalid();
  const answer = parsed.data;
  return {
    accessToken: answer.access_token,
    ...(answer.expires_in === undefined ? {} : { expiresIn: answer.expires_in }),
    ...(answer.refresh_token === undefined ? {} : { refreshToken: answer.refresh_token }),
    data,
  };
};

const endpointsOf = ({
  tokenEndpoint,
  revocationEndpoint,
}: Rfc8628Endpoints): Rfc8628Endpoints => ({
  tokenEndpoint,
  ...(revocationEndpoint === undefined ? {} : { revocationEndpoint }),
});

/**
 * The OAuth 2.0 device grant (RFC 8628) with refresh (RFC 6749 §6), Bearer tokens (RFC 6750) and revocation (RFC 7009) when `metadata` has a `revocationEndpoint`, and GitHub's departures from them.
 * Its server is the token endpoint's origin. A sign-in records the token and revocation endpoints its flow started with, and is polled, refreshed and revoked only there; a stored token endpoint on another origin is a damaged store.
 * Throws, naming only the field and its origin, unless each endpoint is an `https://` URL, or `http://` on a loopback host, with no user name or password.
 */
export function rfc8628({
  clientId,
  scope,
  metadata,
}: Rfc8628Options): DeviceGrant<Rfc8628Flow, Rfc8628Endpoints> {
  const endpoints: OAuthMetadata = {
    tokenEndpoint: metadata.tokenEndpoint,
    deviceAuthorizationEndpoint: metadata.deviceAuthorizationEndpoint,
    ...(metadata.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: metadata.revocationEndpoint }),
  };
  for (const [field, url] of Object.entries(endpoints)) {
    assertServerUrl(`rfc8628: metadata's ${field}`, url);
  }
  const server = new URL(endpoints.tokenEndpoint).origin;
  const onServer = ({ tokenEndpoint }: Rfc8628Endpoints): boolean =>
    URL.canParse(tokenEndpoint) && new URL(tokenEndpoint).origin === server;
  const Endpoints = z.object({
    tokenEndpoint: ServerUrl,
    revocationEndpoint: ServerUrl.optional(),
  });
  const recorded = endpointsOf(endpoints);

  return {
    server,
    tokenData: Endpoints.refine(onServer),
    flowData: Endpoints.extend({ deviceCode: z.string().min(1) }).refine(onServer),
    start: async (call) => {
      const answer = await read(
        call,
        await post(
          call.fetch,
          endpoints.deviceAuthorizationEndpoint,
          form({ client_id: clientId, scope }),
        ),
      );
      if (!answer.ok) throw unruled(call, answer.error);
      const parsed = DeviceAnswer.safeParse(answer.body);
      if (!parsed.success) throw call.invalid();
      const flow = parsed.data;
      return {
        userCode: flow.user_code,
        verificationUri: flow.verification_uri,
        ...(flow.verification_uri_complete === undefined
          ? {}
          : { verificationUriComplete: flow.verification_uri_complete }),
        expiresIn: flow.expires_in,
        interval: flow.interval ?? DEFAULT_INTERVAL_S,
        data: { deviceCode: flow.device_code, ...recorded },
      };
    },
    poll: async (call, flow, timeoutMs) => {
      const answer = await read(
        call,
        await post(
          call.fetch,
          flow.data.tokenEndpoint,
          form({
            grant_type: DEVICE_GRANT,
            device_code: flow.data.deviceCode,
            client_id: clientId,
          }),
          timeoutMs,
        ),
      );
      if (answer.ok) {
        return { kind: "approved", tokens: tokensOf(call, answer.body, endpointsOf(flow.data)) };
      }
      switch (answer.error) {
        case "authorization_pending":
          return { kind: "pending" };
        case "slow_down":
          return { kind: "slow-down" };
        case "access_denied":
          return { kind: "denied" };
        case "expired_token":
        case "invalid_grant":
          return { kind: "expired" };
        default:
          throw unruled(call, answer.error);
      }
    },
    refresh: async (call, set) => {
      const answer = await read(
        call,
        await post(
          call.fetch,
          set.data.tokenEndpoint,
          form({
            grant_type: REFRESH_GRANT,
            refresh_token: set.refreshToken,
            client_id: clientId,
          }),
        ),
      );
      if (answer.ok) return { kind: "refreshed", tokens: tokensOf(call, answer.body, set.data) };
      if (GITHUB_DEAD_REFRESH_TOKEN.has(answer.error)) return { kind: "invalid-grant" };
      throw unruled(call, answer.error);
    },
    revocation: (set) => {
      const endpoint = set.data.revocationEndpoint;
      if (endpoint === undefined) return undefined;
      const [token, hint] =
        set.refreshToken === undefined
          ? [set.accessToken, "access_token"]
          : [set.refreshToken, "refresh_token"];
      return async (call) => {
        const response = await post(
          call.fetch,
          endpoint,
          form({ token, token_type_hint: hint, client_id: clientId }),
        );
        if (response.status !== OK) {
          throw new CliError(
            "AUTH_PROVIDER_INVALID",
            `The revocation endpoint answered ${response.status}.`,
          );
        }
      };
    },
  };
}
