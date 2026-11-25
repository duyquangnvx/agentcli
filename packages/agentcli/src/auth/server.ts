import { z } from "zod";

import type { Resource } from "../index.ts";

/** The provider's endpoints, by their RFC 8414 / RFC 8628 metadata names in camelCase. */
export interface OAuthMetadata {
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

/** The sign-in server one call acts on: its endpoints, its origin, and the store folder its origin names. */
export interface Server {
  readonly origin: string;
  readonly folder: string;
  readonly metadata: OAuthMetadata;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]", "localhost"]);

const isServerUrl = (url: string): boolean => {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
};

/** An absolute `https://` URL, or `http://` on a loopback host: the only ones the device code, tokens and the Operator's sign-in page travel over. */
export const ServerUrl: z.ZodType<string> = z.string().refine(isServerUrl);

const NOT_KEPT = /[^a-z0-9.-]/g;
const HEX = 16;

const percentEncoded = (char: string): string =>
  `%${char.charCodeAt(0).toString(HEX).toUpperCase()}`;

const hostFolder = (hostname: string): string =>
  hostname.startsWith("[")
    ? hostname.replaceAll(":", "-")
    : hostname.replaceAll(NOT_KEPT, percentEncoded);

const folderOf = (url: URL): string =>
  [
    url.protocol.slice(0, -1),
    hostFolder(url.hostname),
    ...(url.port === "" ? [] : [url.port]),
  ].join("_");

/** The server `metadata` names, each endpoint checked, since the device code and tokens go to them: https, or http on a loopback host (RFC 8252 §8.3). Its store folder is named from the token endpoint's origin, such as `https_id.example.com` or `http_127.0.0.1_8080`, so no two origins share one. */
export function serverOf(metadata: OAuthMetadata): Server {
  const endpoints: OAuthMetadata = Object.freeze({
    tokenEndpoint: metadata.tokenEndpoint,
    deviceAuthorizationEndpoint: metadata.deviceAuthorizationEndpoint,
    ...(metadata.revocationEndpoint === undefined
      ? {}
      : { revocationEndpoint: metadata.revocationEndpoint }),
  });
  for (const [field, url] of Object.entries(endpoints)) {
    if (typeof url !== "string" || !isServerUrl(url)) {
      throw new Error(
        `oauth: metadata's ${field} must be an https:// URL, or http:// on 127.0.0.1, [::1] or localhost; it is ${JSON.stringify(url)}.`,
      );
    }
  }
  const token = new URL(endpoints.tokenEndpoint);
  return { origin: token.origin, folder: folderOf(token), metadata: endpoints };
}

/** The Resource that picks the server for one call from the CLI's `env`. */
export type ServerResource = Resource<Server, object, Readonly<Record<never, never>>>;
