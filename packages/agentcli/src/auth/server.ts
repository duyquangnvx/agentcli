import { createHash } from "node:crypto";

import { z } from "zod";

import { isServerUrl } from "../internal/server-url.ts";

/** The URL that names a Server: its origin, or its issuer with the issuer's path. Only `originServer` and `issuerServer` make one. */
export type ServerId = string & z.$brand<"ServerId">;

const ServerIdSchema: z.core.$ZodBranded<z.ZodString, "ServerId"> = z.string().brand<"ServerId">();

/** The sign-in server one call acts on: `url`, its origin, or its issuer with the issuer's path, and the store folder `url` names. */
export interface Server {
  readonly url: ServerId;
  readonly folder: string;
}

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

/** `readable` as a folder name: over 100 characters, its start and `~` and a hash of `whole`; `readable` never holds `~`, so the two kinds cannot collide. */
export const shortened = (readable: string, whole: string): string => {
  if (readable.length <= MAX_FOLDER) return readable;
  const hash = createHash("sha256").update(whole).digest("hex").slice(0, HASH_CHARS);
  return `${readable.slice(0, MAX_FOLDER - HASH_CHARS - HASHED.length)}${HASHED}${hash}`;
};

const ROOT = "/";

const pathOf = (url: URL): string | undefined => (url.pathname === ROOT ? undefined : url.pathname);

const folderOf = (url: URL, server: string): string => {
  const path = pathOf(url);
  return shortened(
    [
      url.protocol.slice(0, -1),
      hostFolder(url.hostname),
      ...(url.port === "" ? [] : [url.port]),
      ...(path === undefined ? [] : [path.replaceAll(NOT_KEPT, percentEncoded)]),
    ].join("_"),
    server,
  );
};

/** The Server `url` names: its origin, followed by its path when it has one other than `/`. */
export const serverUrlOf = (url: URL): string => `${url.origin}${pathOf(url) ?? ""}`;

const originIn = (url: string): string | undefined =>
  URL.canParse(url) ? new URL(url).origin : undefined;

/** Throws naming `what` and only the origin, as a user name, password or query may be secret, unless `url` is a `ServerUrl`. */
export function assertServerUrl(what: string, url: unknown): void {
  if (typeof url === "string" && isServerUrl(url)) return;
  const origin = typeof url === "string" ? originIn(url) : undefined;
  throw new Error(
    `${what} must be an https:// URL, or http:// on 127.0.0.1, [::1] or localhost, with no user name or password; ${origin === undefined ? "it is not a URL" : `its origin is ${origin}`}.`,
  );
}

/** The Server `url` is on, its origin, checked to be a `ServerUrl` (RFC 8252 §8.3) as `what`. */
export function originServer(what: string, url: string): ServerId {
  assertServerUrl(what, url);
  return ServerIdSchema.parse(new URL(url).origin);
}

/** The Server `issuer` names, path included, a path of `/` counting as none; throws naming `what` unless it is a `ServerUrl` with no query or fragment (RFC 8414 §2). */
export function issuerServer(what: string, issuer: string): ServerId {
  assertServerUrl(what, issuer);
  const parsed = new URL(issuer);
  if (issuer.includes("?") || issuer.includes("#")) {
    throw new Error(`${what} must have no query or fragment; its origin is ${parsed.origin}.`);
  }
  return ServerIdSchema.parse(serverUrlOf(parsed));
}

/**
 * The server of `grant`: its `issuer`, path included, when it has one, else the origin of its `server`, each checked as `what`'s.
 * Its store folder is named from its origin, and an issuer's path, such as `https_id.example.com`, `http_127.0.0.1_8080` or `https_id.example.com_%2Frealms%2Fa`; a name over 100 characters keeps a readable start and ends in `~` and a hash of the server, and no two servers share one.
 */
export function serverOf(
  what: string,
  grant: { readonly server: string; readonly issuer?: string | undefined },
): Server {
  const url =
    grant.issuer === undefined
      ? originServer(`${what}'s server`, grant.server)
      : issuerServer(`${what}'s issuer`, grant.issuer);
  return { url, folder: folderOf(new URL(url), url) };
}
