import { z } from "zod";

import { isServerUrl } from "../internal/server-url.ts";

/** The URL that names a Server: its origin, or its issuer with the issuer's path. Only `originServer` and `issuerServer` make one. */
export type ServerId = string & z.$brand<"ServerId">;

const ServerIdSchema: z.core.$ZodBranded<z.ZodString, "ServerId"> = z.string().brand<"ServerId">();

/** The sign-in server one call acts on: `url`, its origin, or its issuer with the issuer's path. */
export interface Server {
  readonly url: ServerId;
}

const ROOT = "/";

/** The path that names a Server beside the origin of `url`: its path, unless that is `/`, which counts as none. */
export const pathOf = (url: URL): string | undefined =>
  url.pathname === ROOT ? undefined : url.pathname;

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

/** The server of `grant`: its `issuer`, path included, when it has one, else the origin of its `server`, each checked as `what`'s. */
export function serverOf(
  what: string,
  grant: { readonly server: string; readonly issuer?: string | undefined },
): Server {
  const url =
    grant.issuer === undefined
      ? originServer(`${what}'s server`, grant.server)
      : issuerServer(`${what}'s issuer`, grant.issuer);
  return { url };
}
