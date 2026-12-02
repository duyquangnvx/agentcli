import { createHash } from "node:crypto";

import { z } from "zod";

import type { Resource } from "../index.ts";
import { isServerUrl } from "../internal/server-url.ts";
import type { Account } from "./account.ts";
import type { Grant, ProviderCall } from "./grant.ts";
import type { StoreAt } from "./store.ts";

/** The sign-in server one call acts on: its origin, and the store folder its origin names. */
export interface Server {
  readonly origin: string;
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

const folderOf = (url: URL): string =>
  shortened(
    [
      url.protocol.slice(0, -1),
      hostFolder(url.hostname),
      ...(url.port === "" ? [] : [url.port]),
    ].join("_"),
    url.origin,
  );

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

/**
 * The server at `url`, checked to be a `ServerUrl` (RFC 8252 §8.3) as `what`.
 * Its store folder is named from its origin, such as `https_id.example.com` or `http_127.0.0.1_8080`; a name over 100 characters keeps a readable start and ends in `~` and a hash of the origin, and no two origins share one.
 */
export function serverOf(what: string, url: string): Server {
  assertServerUrl(what, url);
  const parsed = new URL(url);
  return { origin: parsed.origin, folder: folderOf(parsed) };
}

/** A server picked for one call, with its Device Grant, where its store is, the name `serverName` gives it, and, on a CLI that signs in as several Accounts, the CLI's `identify` with the call's env. */
export interface PickedServer<F, T> extends Server {
  readonly name?: string | undefined;
  readonly grant: Grant<F, T>;
  readonly store: StoreAt<F, T>;
  readonly identify?: ((token: string, call: ProviderCall) => Promise<Account>) | undefined;
}

/** The Resource that picks the server for one call from the CLI's `env`, and the one place its store is found. */
export type ServerResource<F, T> = Resource<
  PickedServer<F, T>,
  object,
  Readonly<Record<never, never>>
>;

/** A picked server as `--server` matches it and `login` and `status` print it: its origin, and its name when the CLI gives one. */
export type NamedServer = Pick<PickedServer<unknown, unknown>, "origin" | "name">;

/** The output fields saying where a call acts: `server`, the origin, which `described` describes, and `serverName`. */
export const whereFields = (
  described: string,
): { readonly server: z.ZodString; readonly serverName: z.ZodOptional<z.ZodString> } => ({
  server: z.string().describe(described),
  serverName: z
    .string()
    .optional()
    .describe(
      "What the CLI calls the server, such as prod, which --server matches too; absent when the CLI gives no name",
    ),
});

export type Where = z.input<z.ZodObject<ReturnType<typeof whereFields>>>;

/** Where a call acts, as `whereFields` declares it. */
export const whereOf = ({ origin, name }: NamedServer): Where =>
  name === undefined ? { server: origin } : { server: origin, serverName: name };
