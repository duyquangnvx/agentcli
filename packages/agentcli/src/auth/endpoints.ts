import { z } from "zod";

import { jsonOrUndefined } from "../internal/json.ts";
import { isServerUrl, ServerUrl } from "../internal/server-url.ts";
import type { ProviderCall } from "./grant.ts";
import { assertServerUrl } from "./server.ts";

/** An authorization server that publishes its endpoints (RFC 8414, or OpenID Connect Discovery), named by its issuer identifier: an `https://` URL, or `http://` on a loopback host, with no query or fragment. */
export interface IssuerMetadata {
  readonly issuer: string;
}

/** The token and revocation endpoints a sign-in records, its tokens refreshed and revoked only there. */
export interface RecordedEndpoints {
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/** What a Grant needs of an issuer's metadata, by its RFC 8414 names in camelCase. */
export interface Discovered extends RecordedEndpoints {
  readonly issuer: string;
  readonly authorizationEndpoint?: string | undefined;
  readonly deviceAuthorizationEndpoint?: string | undefined;
  readonly authorizationResponseIssParameterSupported: boolean;
}

/** Where a Grant's endpoints come from: written by hand, or discovered from an issuer at `login` and checked again before a refresh or revocation. */
export interface EndpointSource<M extends RecordedEndpoints> {
  readonly server: string;
  onServer(recorded: RecordedEndpoints): boolean;
  atLogin(call: ProviderCall): Promise<M>;
  check(call: ProviderCall, recorded: RecordedEndpoints): Promise<void>;
}

const OK = 200;
const NOT_FOUND = 404;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERRORS = 500;

const Document = z.object({
  issuer: z.string(),
  authorization_endpoint: ServerUrl.optional(),
  token_endpoint: ServerUrl,
  device_authorization_endpoint: ServerUrl.optional(),
  revocation_endpoint: ServerUrl.optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});

/** The schema of the endpoints a sign-in records, for a Grant's `tokenData`. */
export const RecordedSchema: z.ZodObject<{
  tokenEndpoint: z.ZodType<string>;
  revocationEndpoint: z.ZodOptional<z.ZodType<string>>;
}> = z.object({
  tokenEndpoint: ServerUrl,
  revocationEndpoint: ServerUrl.optional(),
});

export const recordedOf = ({
  tokenEndpoint,
  revocationEndpoint,
}: RecordedEndpoints): RecordedEndpoints => ({
  tokenEndpoint,
  ...(revocationEndpoint === undefined ? {} : { revocationEndpoint }),
});

/** Throws naming `what` unless `issuer` is a `ServerUrl` with no query or fragment (RFC 8414 §2). */
export function assertIssuer(what: string, issuer: string): void {
  assertServerUrl(what, issuer);
  if (issuer.includes("?") || issuer.includes("#")) {
    throw new Error(
      `${what} must have no query or fragment; its origin is ${new URL(issuer).origin}.`,
    );
  }
}

/** RFC 8414 §3.1 inserts the well-known path before the issuer's path; OpenID Connect Discovery §4 appends it. Either drops a terminating `/`. */
export const metadataUrls = (issuer: string): readonly [string, string] => {
  const { origin, pathname } = new URL(issuer);
  const path = pathname.replace(/\/$/, "");
  return [
    `${origin}/.well-known/oauth-authorization-server${path}`,
    `${origin}${path}/.well-known/openid-configuration`,
  ];
};

type Discovery =
  | { readonly kind: "found"; readonly metadata: Discovered }
  | { readonly kind: "unavailable" }
  | { readonly kind: "invalid"; readonly hint: string };

const answeredAt = async (call: ProviderCall, url: string): Promise<Response> =>
  call.fetch(url, { headers: { accept: "application/json" } });

const unavailable = (status: number): boolean =>
  status === TOO_MANY_REQUESTS || status >= SERVER_ERRORS;

async function discover(call: ProviderCall, issuer: string): Promise<Discovery> {
  const [rfc8414, oidc] = metadataUrls(issuer);
  const invalid = (problem: string): Discovery => ({
    kind: "invalid",
    hint: `Tell the Operator to check the CLI's issuer, ${issuer}: ${problem}`,
  });
  let response = await answeredAt(call, rfc8414);
  if (response.status === NOT_FOUND) response = await answeredAt(call, oidc);
  if (unavailable(response.status)) return { kind: "unavailable" };
  if (response.status === NOT_FOUND) {
    return invalid(`it publishes no metadata at ${rfc8414} or ${oidc}.`);
  }
  const parsed =
    response.status === OK ? Document.safeParse(jsonOrUndefined(await response.text())) : undefined;
  if (parsed === undefined || !parsed.success) {
    return invalid(
      "its metadata must be JSON with a token_endpoint, each endpoint an https:// URL.",
    );
  }
  const document = parsed.data;
  if (document.issuer !== issuer) {
    return invalid("the issuer its metadata names must be the same, character for character.");
  }
  return {
    kind: "found",
    metadata: {
      issuer,
      tokenEndpoint: document.token_endpoint,
      ...(document.revocation_endpoint === undefined
        ? {}
        : { revocationEndpoint: document.revocation_endpoint }),
      ...(document.authorization_endpoint === undefined
        ? {}
        : { authorizationEndpoint: document.authorization_endpoint }),
      ...(document.device_authorization_endpoint === undefined
        ? {}
        : { deviceAuthorizationEndpoint: document.device_authorization_endpoint }),
      authorizationResponseIssParameterSupported:
        document.authorization_response_iss_parameter_supported === true,
    },
  };
}

const sameEndpoints = (a: RecordedEndpoints, b: RecordedEndpoints): boolean =>
  a.tokenEndpoint === b.tokenEndpoint && a.revocationEndpoint === b.revocationEndpoint;

/** Endpoints written by hand, whose Server is the token endpoint's origin: a recorded token endpoint on another origin is a damaged store. */
export function handWritten<M extends RecordedEndpoints>(
  what: string,
  metadata: M,
  urls: readonly (keyof M & string)[],
): EndpointSource<M> {
  for (const field of urls) {
    const url = metadata[field];
    if (url !== undefined) assertServerUrl(`${what}: metadata's ${field}`, url);
  }
  const server = new URL(metadata.tokenEndpoint).origin;
  return {
    server,
    onServer: ({ tokenEndpoint }) =>
      isServerUrl(tokenEndpoint) && new URL(tokenEndpoint).origin === server,
    atLogin: async () => metadata,
    check: async () => undefined,
  };
}

/** What a Grant takes from an issuer's metadata: its endpoints, or the field it needs that the metadata lacks. */
export type Picked<M> =
  | { readonly ok: true; readonly endpoints: M }
  | { readonly ok: false; readonly missing: string };

/**
 * Endpoints discovered from `issuer`, which is the Server, path included. `login` reads them; metadata that names another issuer, or lacks a field `pick` needs, is `AUTH_PROVIDER_INVALID`.
 * Before a refresh or revocation they are read again: a discovery that fails is `UNAVAILABLE`, and recorded endpoints that differ from those discovered are `TOKEN_STORE_UNREADABLE`.
 */
export function fromIssuer<M extends RecordedEndpoints>(
  what: string,
  issuer: string,
  pick: (discovered: Discovered) => Picked<M>,
): EndpointSource<M> {
  assertIssuer(`${what}: metadata's issuer`, issuer);
  return {
    server: issuer,
    onServer: () => true,
    atLogin: async (call) => {
      const discovery = await discover(call, issuer);
      if (discovery.kind === "unavailable") throw call.unavailable();
      if (discovery.kind === "invalid") throw call.invalid({ hint: discovery.hint });
      const picked = pick(discovery.metadata);
      if (!picked.ok) {
        throw call.invalid({
          hint: `Tell the Operator to check the CLI's issuer, ${issuer}: its metadata gives no ${picked.missing}, which this sign-in needs.`,
        });
      }
      return picked.endpoints;
    },
    check: async (call, recorded) => {
      const discovery = await discover(call, issuer);
      if (discovery.kind !== "found") throw call.unavailable();
      if (!sameEndpoints(recordedOf(discovery.metadata), recordedOf(recorded))) {
        throw call.unreadable();
      }
    },
  };
}
