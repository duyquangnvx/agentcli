import { z } from "zod";

import type { CliError } from "../index.ts";
import {
  type EndpointSource,
  fromIssuer,
  handWritten,
  type IssuerMetadata,
  type RecordedEndpoints,
  RecordedSchema,
  recordedOf,
} from "./endpoints.ts";
import type { DeviceGrant, ProviderCall } from "./grant.ts";
import {
  assertNoOwnParameters,
  form,
  post,
  read,
  registeredOnly,
  revocationAt,
  tokensOf,
} from "./oauth-wire.ts";

/** The provider's endpoints, by their RFC 8414 / RFC 8628 metadata names in camelCase. */
export interface DeviceMetadata {
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/** `clientId` is the OAuth client's public ID, `scope` is sent as is, `metadata` gives the server's endpoints, or the issuer that publishes them, and `deviceAuthorizationParameters` are added to the device authorization request, such as a device name the provider shows on the sign-in. */
export interface DeviceGrantOptions {
  readonly clientId: string;
  readonly scope?: string | undefined;
  readonly metadata: DeviceMetadata | IssuerMetadata;
  readonly deviceAuthorizationParameters?: Readonly<Record<string, string>> | undefined;
}

export interface DeviceGrantFlow extends RecordedEndpoints {
  readonly deviceCode: string;
}

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_GRANT = "refresh_token";
const DEFAULT_INTERVAL_S = 5;

const OWN_DEVICE_AUTHORIZATION_PARAMETERS: ReadonlySet<string> = new Set(["client_id", "scope"]);

const CLIENT_SETUP_HINT =
  "Tell the Operator to check the CLI's OAuth client ID and that Device Flow is enabled on its app at the provider.";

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

const unruled = (call: ProviderCall, error: string): CliError => {
  if (GITHUB_CLIENT_SETUP_ERRORS.has(error)) return call.invalid({ hint: CLIENT_SETUP_HINT });
  return registeredOnly(call, error);
};

const sourceOf = (metadata: DeviceMetadata | IssuerMetadata): EndpointSource<DeviceMetadata> =>
  "tokenEndpoint" in metadata
    ? handWritten(
        "deviceGrant",
        {
          tokenEndpoint: metadata.tokenEndpoint,
          deviceAuthorizationEndpoint: metadata.deviceAuthorizationEndpoint,
          ...(metadata.revocationEndpoint === undefined
            ? {}
            : { revocationEndpoint: metadata.revocationEndpoint }),
        },
        ["tokenEndpoint", "deviceAuthorizationEndpoint", "revocationEndpoint"],
      )
    : fromIssuer("deviceGrant", metadata.issuer, ({ deviceAuthorizationEndpoint, ...recorded }) =>
        deviceAuthorizationEndpoint === undefined
          ? { ok: false, missing: "device_authorization_endpoint" }
          : { ok: true, endpoints: { ...recordedOf(recorded), deviceAuthorizationEndpoint } },
      );

/**
 * The Device Grant for the OAuth 2.0 device flow (RFC 8628) with refresh, Bearer tokens and revocation (RFC 7009), and GitHub's departures from them.
 * With endpoints written in `metadata`, its server is the token endpoint's origin. With `{ issuer }`, its server is the issuer, path included, and `login` discovers the endpoints (RFC 8414, else OpenID Connect Discovery), which a refresh or revocation discovers again to check those recorded.
 * Throws, naming only the field and its origin, unless each endpoint or the issuer is an `https://` URL, or `http://` on a loopback host, with no user name or password, and when `deviceAuthorizationParameters` names a parameter the grant sends itself.
 */
export function deviceGrant({
  clientId,
  scope,
  metadata,
  deviceAuthorizationParameters = {},
}: DeviceGrantOptions): DeviceGrant<DeviceGrantFlow, RecordedEndpoints> {
  const source = sourceOf(metadata);
  assertNoOwnParameters(
    "deviceGrant: deviceAuthorizationParameters",
    deviceAuthorizationParameters,
    OWN_DEVICE_AUTHORIZATION_PARAMETERS,
  );
  const onServer = (recorded: RecordedEndpoints): boolean => source.onServer(recorded);

  return {
    kind: "device",
    server: source.server,
    tokenData: RecordedSchema.refine(onServer),
    flowData: RecordedSchema.extend({ deviceCode: z.string().min(1) }).refine(onServer),
    start: async (call) => {
      const endpoints = await source.atLogin(call);
      const answer = await read(
        call,
        await post(
          call.fetch,
          endpoints.deviceAuthorizationEndpoint,
          form({ ...deviceAuthorizationParameters, client_id: clientId, scope }),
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
        data: { deviceCode: flow.device_code, ...recordedOf(endpoints) },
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
        return { kind: "approved", tokens: tokensOf(call, answer.body, recordedOf(flow.data)) };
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
      await source.check(call, set.data);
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
      const revoke = revocationAt(endpoint, set, { client_id: clientId });
      return async (call) => {
        await source.check(call, set.data);
        await revoke(call);
      };
    },
  };
}
