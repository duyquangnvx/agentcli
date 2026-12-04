import type { CliError } from "../index.ts";
import {
  assertIssuer,
  type EndpointSource,
  fromIssuer,
  handWritten,
  type IssuerMetadata,
  type RecordedEndpoints,
  RecordedSchema,
  recordedOf,
} from "./endpoints.ts";
import type { LoopbackGrant, ProviderCall, ResponseIssuer } from "./grant.ts";
import {
  assertNoOwnParameters,
  form,
  post,
  read,
  registeredOnly,
  revocationAt,
  tokensOf,
} from "./oauth-wire.ts";

/**
 * The provider's endpoints for a browser sign-in, by their RFC 8414 metadata names in camelCase.
 * `issuer`, when given, is checked against the `iss` the redirect carries (RFC 9207), which `authorizationResponseIssParameterSupported` makes required; it does not change the server, which stays the token endpoint's origin.
 */
export interface LoopbackMetadata {
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
  readonly issuer?: string | undefined;
  readonly authorizationResponseIssParameterSupported?: boolean | undefined;
}

/**
 * `clientId` is the OAuth client's ID, and `clientSecret` the secret an installed app's client may be issued, which is not confidential (RFC 8252 §8.5) and goes in the body as `client_secret_post`.
 * `scope` is sent as is, `metadata` gives the server's endpoints, or the issuer that publishes them, and `authorizationParameters` are added to the authorization URL, such as Google's `access_type=offline` and `prompt=consent`.
 */
export interface LoopbackGrantOptions {
  readonly clientId: string;
  readonly clientSecret?: string | undefined;
  readonly scope?: string | undefined;
  readonly metadata: LoopbackMetadata | IssuerMetadata;
  readonly authorizationParameters?: Readonly<Record<string, string>> | undefined;
}

const CODE_GRANT = "authorization_code";
const REFRESH_GRANT = "refresh_token";

const OWN_PARAMETERS: ReadonlySet<string> = new Set([
  "response_type",
  "client_id",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
]);

const CLIENT_SETUP_HINT =
  "Tell the Operator to check the CLI's OAuth client ID and secret, and that its client at the provider is an installed or desktop app.";

const unruled = (call: ProviderCall, error: string): CliError =>
  error === "invalid_client" || error === "unauthorized_client"
    ? call.invalid({ error, hint: CLIENT_SETUP_HINT })
    : registeredOnly(call, error);

const sourceOf = (
  metadata: LoopbackMetadata | IssuerMetadata,
): EndpointSource<LoopbackMetadata> => {
  if (!("tokenEndpoint" in metadata)) {
    return fromIssuer("loopbackGrant", metadata.issuer, (discovered) =>
      discovered.authorizationEndpoint === undefined
        ? { ok: false, missing: "authorization_endpoint" }
        : {
            ok: true,
            endpoints: {
              ...recordedOf(discovered),
              authorizationEndpoint: discovered.authorizationEndpoint,
              issuer: discovered.issuer,
              authorizationResponseIssParameterSupported:
                discovered.authorizationResponseIssParameterSupported,
            },
          },
    );
  }
  if (metadata.issuer !== undefined)
    assertIssuer("loopbackGrant: metadata's issuer", metadata.issuer);
  return handWritten(
    "loopbackGrant",
    {
      authorizationEndpoint: metadata.authorizationEndpoint,
      ...recordedOf(metadata),
      ...(metadata.issuer === undefined ? {} : { issuer: metadata.issuer }),
      authorizationResponseIssParameterSupported:
        metadata.authorizationResponseIssParameterSupported === true,
    },
    ["authorizationEndpoint", "tokenEndpoint", "revocationEndpoint"],
  );
};

const responseIssuerOf = ({
  issuer,
  authorizationResponseIssParameterSupported,
}: LoopbackMetadata): ResponseIssuer | undefined =>
  issuer === undefined
    ? undefined
    : { issuer, required: authorizationResponseIssParameterSupported === true };

/**
 * The Loopback Grant for an installed app's Authorization Code grant with PKCE `S256` on a loopback redirect (RFC 8252, RFC 7636), with refresh, Bearer tokens and revocation (RFC 7009), and the redirect's `iss` checked when it knows its issuer (RFC 9207).
 * With endpoints written in `metadata`, its server is the token endpoint's origin. With `{ issuer }`, its server is the issuer, path included, and `login` discovers the endpoints (RFC 8414, else OpenID Connect Discovery), which a refresh or revocation discovers again to check those recorded.
 * Throws, naming only the field and its origin, unless each endpoint or the issuer is an `https://` URL, or `http://` on a loopback host, with no user name or password, and when `authorizationParameters` names a parameter the grant sends itself.
 */
export function loopbackGrant({
  clientId,
  clientSecret,
  scope,
  metadata,
  authorizationParameters = {},
}: LoopbackGrantOptions): LoopbackGrant<RecordedEndpoints> {
  const source = sourceOf(metadata);
  assertNoOwnParameters(
    "loopbackGrant: authorizationParameters",
    authorizationParameters,
    OWN_PARAMETERS,
  );
  const client = { client_id: clientId, client_secret: clientSecret };

  return {
    kind: "loopback",
    server: source.server,
    tokenData: RecordedSchema.refine((recorded) => source.onServer(recorded)),
    authorization: async (call, { redirectUri, state, codeChallenge }) => {
      const endpoints = await source.atLogin(call);
      const url = new URL(endpoints.authorizationEndpoint);
      const parameters = {
        ...authorizationParameters,
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        ...(scope === undefined ? {} : { scope }),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      };
      for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
      const responseIssuer = responseIssuerOf(endpoints);
      return { url: url.href, ...(responseIssuer === undefined ? {} : { responseIssuer }) };
    },
    exchange: async (call, { code, codeVerifier, redirectUri }) => {
      const endpoints = await source.atLogin(call);
      const answer = await read(
        call,
        await post(
          call.fetch,
          endpoints.tokenEndpoint,
          form({
            grant_type: CODE_GRANT,
            code,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier,
            ...client,
          }),
        ),
      );
      if (!answer.ok) throw unruled(call, answer.error);
      return tokensOf(call, answer.body, recordedOf(endpoints));
    },
    refresh: async (call, set) => {
      await source.check(call, set.data);
      const answer = await read(
        call,
        await post(
          call.fetch,
          set.data.tokenEndpoint,
          form({ grant_type: REFRESH_GRANT, refresh_token: set.refreshToken, ...client }),
        ),
      );
      if (answer.ok) return { kind: "refreshed", tokens: tokensOf(call, answer.body, set.data) };
      if (answer.error === "invalid_grant") return { kind: "invalid-grant" };
      throw unruled(call, answer.error);
    },
    revocation: (set) => {
      const endpoint = set.data.revocationEndpoint;
      if (endpoint === undefined) return undefined;
      const revoke = revocationAt(endpoint, set, client);
      return async (call) => {
        await source.check(call, set.data);
        await revoke(call);
      };
    },
  };
}
