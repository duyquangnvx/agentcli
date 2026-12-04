import { z } from "zod";

import type { CliError } from "../index.ts";
import { ServerUrl } from "../internal/server-url.ts";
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
import { assertServerUrl } from "./server.ts";

/** The provider's endpoints, by their RFC 8414 / RFC 8628 metadata names in camelCase. */
export interface DeviceMetadata {
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/** `clientId` is the OAuth client's public ID, `scope` is sent as is, `metadata` gives the server's endpoints, and `deviceAuthorizationParameters` are added to the device authorization request, such as a device name the provider shows on the sign-in. */
export interface DeviceGrantOptions {
  readonly clientId: string;
  readonly scope?: string | undefined;
  readonly metadata: DeviceMetadata;
  readonly deviceAuthorizationParameters?: Readonly<Record<string, string>> | undefined;
}

export interface RecordedEndpoints {
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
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

const endpointsOf = ({
  tokenEndpoint,
  revocationEndpoint,
}: RecordedEndpoints): RecordedEndpoints => ({
  tokenEndpoint,
  ...(revocationEndpoint === undefined ? {} : { revocationEndpoint }),
});

/** The Device Grant for the OAuth 2.0 device flow (RFC 8628) with refresh, Bearer tokens and revocation, and GitHub's departures from them, whose server is the token endpoint's origin. Throws, naming only the field and its origin, unless each endpoint is an `https://` URL, or `http://` on a loopback host, with no user name or password, and when `deviceAuthorizationParameters` names a parameter the grant sends itself. */
export function deviceGrant({
  clientId,
  scope,
  metadata,
  deviceAuthorizationParameters = {},
}: DeviceGrantOptions): DeviceGrant<DeviceGrantFlow, RecordedEndpoints> {
  const endpoints: DeviceMetadata = {
    tokenEndpoint: metadata.tokenEndpoint,
    deviceAuthorizationEndpoint: metadata.deviceAuthorizationEndpoint,
    ...(metadata.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: metadata.revocationEndpoint }),
  };
  for (const [field, url] of Object.entries(endpoints)) {
    assertServerUrl(`deviceGrant: metadata's ${field}`, url);
  }
  assertNoOwnParameters(
    "deviceGrant: deviceAuthorizationParameters",
    deviceAuthorizationParameters,
    OWN_DEVICE_AUTHORIZATION_PARAMETERS,
  );
  const server = new URL(endpoints.tokenEndpoint).origin;
  const onServer = ({ tokenEndpoint }: RecordedEndpoints): boolean =>
    URL.canParse(tokenEndpoint) && new URL(tokenEndpoint).origin === server;
  const Endpoints = z.object({
    tokenEndpoint: ServerUrl,
    revocationEndpoint: ServerUrl.optional(),
  });
  const recorded = endpointsOf(endpoints);

  return {
    kind: "device",
    server,
    tokenData: Endpoints.refine(onServer),
    flowData: Endpoints.extend({ deviceCode: z.string().min(1) }).refine(onServer),
    start: async (call) => {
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
      return endpoint === undefined
        ? undefined
        : revocationAt(endpoint, set, { client_id: clientId });
    },
  };
}
