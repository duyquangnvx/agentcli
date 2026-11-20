import type { CliError, Clock, CtxFetch } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { parseJson } from "./json.ts";
import type { DeviceFlow, TokenSet } from "./store.ts";

export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** RFC 8628 §3.2: the interval when the provider sends none, and what `slow_down` adds to it (§3.5). */
export const DEFAULT_INTERVAL_S = 5;
export const SLOW_DOWN_S = 5;
const MS_PER_S = 1000;

export interface ProviderCall {
  readonly fetch: CtxFetch;
  readonly clock: Clock;
  /** The error for an answer that cannot be used, with its OAuth error code when it sent a printable one. */
  readonly invalid: (oauthError: string | undefined) => CliError;
}

export interface Client {
  readonly clientId: string;
  readonly scope?: string | undefined;
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
}

/** What one poll of the token endpoint answered (RFC 8628 §3.5). */
export type PollAnswer =
  | { readonly kind: "pending" }
  | { readonly kind: "slow-down" }
  | { readonly kind: "approved"; readonly set: TokenSet }
  | { readonly kind: "denied" }
  | { readonly kind: "expired" };

const DeviceAnswer = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().min(1),
  verification_uri_complete: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  interval: z.number().positive().optional(),
});

const TokenAnswer = z.object({
  access_token: z.string().min(1),
  token_type: z.string().min(1),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
});

const ErrorAnswer = z.object({ error: z.string() });

// RFC 6749 §5.2: an error code is only these characters, so one made of others is not echoed.
const ERROR_CODE = /^[\x20\x21\x23-\x5B\x5D-\x7E]+$/;

const OK = 200;

const form = (fields: Readonly<Record<string, string | undefined>>): URLSearchParams =>
  new URLSearchParams(
    Object.entries(fields).flatMap(([name, value]): [string, string][] =>
      value === undefined ? [] : [[name, value]],
    ),
  );

const post = (call: ProviderCall, url: string, body: URLSearchParams): Promise<Response> =>
  call.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  });

/** The answer's body as JSON, its OAuth error code when it is not a 200, or a failure naming neither. */
const read = async (
  call: ProviderCall,
  response: Response,
): Promise<
  { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly error: string }
> => {
  const body = parseJson(await response.text());
  if (response.status === OK) return { ok: true, body };
  const parsed = ErrorAnswer.safeParse(body);
  if (!parsed.success) throw call.invalid(undefined);
  return { ok: false, error: parsed.data.error };
};

const unruled = (call: ProviderCall, error: string): CliError =>
  call.invalid(ERROR_CODE.test(error) ? error : undefined);

export async function startDeviceFlow(call: ProviderCall, client: Client): Promise<DeviceFlow> {
  const answer = await read(
    call,
    await post(
      call,
      client.deviceAuthorizationEndpoint,
      form({ client_id: client.clientId, scope: client.scope }),
    ),
  );
  if (!answer.ok) throw unruled(call, answer.error);
  const parsed = DeviceAnswer.safeParse(answer.body);
  if (!parsed.success) throw call.invalid(undefined);
  const flow = parsed.data;
  return {
    deviceCode: flow.device_code,
    userCode: flow.user_code,
    verificationUri: flow.verification_uri,
    ...(flow.verification_uri_complete === undefined
      ? {}
      : { verificationUriComplete: flow.verification_uri_complete }),
    expiresAt: Math.round(call.clock.now() + flow.expires_in * MS_PER_S),
    interval: flow.interval ?? DEFAULT_INTERVAL_S,
  };
}

export async function pollDeviceFlow(
  call: ProviderCall,
  client: Client,
  flow: DeviceFlow,
): Promise<PollAnswer> {
  const answer = await read(
    call,
    await post(
      call,
      client.tokenEndpoint,
      form({ grant_type: DEVICE_GRANT, device_code: flow.deviceCode, client_id: client.clientId }),
    ),
  );
  if (answer.ok) {
    const parsed = TokenAnswer.safeParse(answer.body);
    if (!parsed.success) throw call.invalid(undefined);
    const set = parsed.data;
    return {
      kind: "approved",
      set: {
        accessToken: set.access_token,
        ...(set.expires_in === undefined
          ? {}
          : { expiresAt: Math.round(call.clock.now() + set.expires_in * MS_PER_S) }),
        ...(set.refresh_token === undefined ? {} : { refreshToken: set.refresh_token }),
        afterRejection: false,
      },
    };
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
}
