import { z } from "zod";

import { ServerUrl } from "./server.ts";
import { type DeviceFlow, type TokenSet } from "./store.ts";
import {
  form,
  type ProviderCall,
  post,
  read,
  timeIn,
  tokenSetOf,
  unruled,
} from "./token-endpoint.ts";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** RFC 8628 §3.2: the interval when the provider sends none, and what `slow_down` adds to it (§3.5). */
const DEFAULT_INTERVAL_S = 5;
export const SLOW_DOWN_S = 5;

export interface Client {
  readonly clientId: string;
  readonly scope?: string | undefined;
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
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
  verification_uri: ServerUrl,
  verification_uri_complete: ServerUrl.optional(),
  expires_in: z.number().positive(),
  interval: z.number().positive().optional(),
});

export async function startDeviceFlow(call: ProviderCall, client: Client): Promise<DeviceFlow> {
  const answer = await read(
    call,
    await post(
      call.fetch,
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
    expiresAt: timeIn(call, flow.expires_in),
    interval: flow.interval ?? DEFAULT_INTERVAL_S,
  };
}

/** One poll of the token endpoint, sent with at most `timeoutMs` to answer. */
export async function pollDeviceFlow(
  call: ProviderCall,
  client: Client,
  flow: DeviceFlow,
  timeoutMs: number,
): Promise<PollAnswer> {
  const answer = await read(
    call,
    await post(
      call.fetch,
      client.tokenEndpoint,
      form({ grant_type: DEVICE_GRANT, device_code: flow.deviceCode, client_id: client.clientId }),
      timeoutMs,
    ),
  );
  if (answer.ok) {
    return {
      kind: "approved",
      set: tokenSetOf(call, answer.body, {
        afterRejection: false,
        endpoints: {
          tokenEndpoint: client.tokenEndpoint,
          ...(client.revocationEndpoint === undefined
            ? {}
            : { revocationEndpoint: client.revocationEndpoint }),
        },
      }),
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
