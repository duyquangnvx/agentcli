import { z } from "zod";

import type { CliError } from "../index.ts";
import { ServerUrl } from "../internal/server-url.ts";
import type { LoopbackGrant, ProviderCall } from "./grant.ts";
import { form, post, read, registeredOnly, revocationAt, tokensOf } from "./oauth-wire.ts";
import { assertServerUrl } from "./server.ts";

/** The provider's endpoints for a browser sign-in, by their RFC 8414 metadata names in camelCase. */
export interface Rfc8252Metadata {
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/**
 * `clientId` is the OAuth client's ID, and `clientSecret` the secret an installed app's client may be issued, which is not confidential (RFC 8252 §8.5) and goes in the body as `client_secret_post`.
 * `scope` is sent as is, `metadata` gives the server's endpoints, and `authorizationParameters` are added to the authorization URL, such as Google's `access_type=offline` and `prompt=consent`.
 */
export interface Rfc8252Options {
  readonly clientId: string;
  readonly clientSecret?: string | undefined;
  readonly scope?: string | undefined;
  readonly metadata: Rfc8252Metadata;
  readonly authorizationParameters?: Readonly<Record<string, string>> | undefined;
}

export interface Rfc8252Endpoints {
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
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

/** The Loopback Grant for an installed app's Authorization Code grant with PKCE `S256` on a loopback redirect (RFC 8252, RFC 7636), with refresh, Bearer tokens and revocation, whose server is the token endpoint's origin. Throws, naming only the field and its origin, unless each endpoint is an `https://` URL, or `http://` on a loopback host, with no user name or password, and when `authorizationParameters` names a parameter the grant sends itself. */
export function rfc8252({
  clientId,
  clientSecret,
  scope,
  metadata,
  authorizationParameters = {},
}: Rfc8252Options): LoopbackGrant<Rfc8252Endpoints> {
  const endpoints: Rfc8252Metadata = {
    authorizationEndpoint: metadata.authorizationEndpoint,
    tokenEndpoint: metadata.tokenEndpoint,
    ...(metadata.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: metadata.revocationEndpoint }),
  };
  for (const [field, url] of Object.entries(endpoints)) {
    assertServerUrl(`rfc8252: metadata's ${field}`, url);
  }
  const taken = Object.keys(authorizationParameters).filter((name) => OWN_PARAMETERS.has(name));
  if (taken.length > 0) {
    throw new Error(
      `rfc8252: authorizationParameters names ${taken.join(", ")}, which the grant sends itself; remove ${taken.length === 1 ? "it" : "them"}.`,
    );
  }
  const server = new URL(endpoints.tokenEndpoint).origin;
  const onServer = ({ tokenEndpoint }: Rfc8252Endpoints): boolean =>
    URL.canParse(tokenEndpoint) && new URL(tokenEndpoint).origin === server;
  const recorded: Rfc8252Endpoints = {
    tokenEndpoint: endpoints.tokenEndpoint,
    ...(endpoints.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: endpoints.revocationEndpoint }),
  };
  const client = { client_id: clientId, client_secret: clientSecret };

  return {
    kind: "loopback",
    server,
    tokenData: z
      .object({ tokenEndpoint: ServerUrl, revocationEndpoint: ServerUrl.optional() })
      .refine(onServer),
    authorizationUrl: ({ redirectUri, state, codeChallenge }) => {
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
      return url.href;
    },
    exchange: async (call, { code, codeVerifier, redirectUri }) => {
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
      return tokensOf(call, answer.body, recorded);
    },
    refresh: async (call, set) => {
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
      return endpoint === undefined ? undefined : revocationAt(endpoint, set, client);
    },
  };
}
