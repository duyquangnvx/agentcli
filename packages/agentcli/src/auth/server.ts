import { createHash } from "node:crypto";

import { z } from "zod";

import type { Resource } from "../index.ts";
import type { StoreAt } from "./store.ts";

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
  const { protocol, hostname, username, password } = new URL(url);
  if (username !== "" || password !== "") return false;
  return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
};

/**
 * An absolute `https://` URL, or `http://` on a loopback host, with no user name or password: the only ones the device code, tokens and the Operator's sign-in page travel over.
 * The host is judged as the URL parser normalizes it, so `http://127.1` counts as `127.0.0.1` and `http://LOCALHOST` as `localhost`.
 */
export const ServerUrl: z.ZodType<string> = z.string().refine(isServerUrl);

const NOT_KEPT = /[^a-z0-9.-]/g;
const HEX = 16;

const percentEncoded = (char: string): string =>
  `%${char.charCodeAt(0).toString(HEX).toUpperCase()}`;

const hostFolder = (hostname: string): string =>
  hostname.startsWith("[")
    ? hostname.replaceAll(":", "-")
    : hostname.replaceAll(NOT_KEPT, percentEncoded);

const MAX_FOLDER = 100;
const HASH_CHARS = 32;
const HASHED = "~";

const folderOf = (url: URL): string => {
  const readable = [
    url.protocol.slice(0, -1),
    hostFolder(url.hostname),
    ...(url.port === "" ? [] : [url.port]),
  ].join("_");
  if (readable.length <= MAX_FOLDER) return readable;
  const hash = createHash("sha256").update(url.origin).digest("hex").slice(0, HASH_CHARS);
  return `${readable.slice(0, MAX_FOLDER - HASH_CHARS - HASHED.length)}${HASHED}${hash}`;
};

const originIn = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

/**
 * The server `metadata` names, each endpoint checked to be a `ServerUrl`, since the device code and tokens go to them (RFC 8252 §8.3); an error names only the field and origin, as a user name, password or query may be secret.
 * Its store folder is named from the token endpoint's origin, such as `https_id.example.com` or `http_127.0.0.1_8080`; a name over 100 characters keeps a readable start and ends in `~` and a hash of the origin, and no two origins share one.
 */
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
      const origin = typeof url === "string" ? originIn(url) : undefined;
      throw new Error(
        `oauth: metadata's ${field} must be an https:// URL, or http:// on 127.0.0.1, [::1] or localhost, with no user name or password; ${origin === undefined ? "it is not a URL" : `its origin is ${origin}`}.`,
      );
    }
  }
  const token = new URL(endpoints.tokenEndpoint);
  return { origin: token.origin, folder: folderOf(token), metadata: endpoints };
}

/** A server picked for one call, with where its store is. */
export interface PickedServer extends Server {
  readonly store: StoreAt;
}

/** The Resource that picks the server for one call from the CLI's `env`, and the one place its store is found. */
export type ServerResource = Resource<PickedServer, object, Readonly<Record<never, never>>>;
