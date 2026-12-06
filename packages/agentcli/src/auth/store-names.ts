import { createHash } from "node:crypto";

import { pathOf, type ServerId } from "./server.ts";

export const AUTH_FOLDER = "auth";
export const TOKENS_FILE = "tokens.json";
export const DEVICE_FILE = "device.json";
export const LOOPBACK_FILE = "loopback.json";

const SERVER_NOT_KEPT = /[^a-z0-9.-]/g;
const ACCOUNT_NOT_KEPT = /[^a-z0-9-]/gu;
const HEX = 16;
const BYTE_DIGITS = 2;

const percentEncodedChar = (char: string): string =>
  `%${char.charCodeAt(0).toString(HEX).toUpperCase()}`;

const percentEncodedBytes = (char: string): string =>
  [...new TextEncoder().encode(char)]
    .map((byte) => `%${byte.toString(HEX).toUpperCase().padStart(BYTE_DIGITS, "0")}`)
    .join("");

const hostFolder = (hostname: string): string =>
  hostname.startsWith("[")
    ? hostname.replaceAll(":", "-")
    : hostname.replaceAll(SERVER_NOT_KEPT, percentEncodedChar);

const MAX_FOLDER = 100;
const HASH_CHARS = 32;
const HASHED = "~";

const shortened = (readable: string, whole: string): string => {
  if (readable.length <= MAX_FOLDER) return readable;
  const hash = createHash("sha256").update(whole).digest("hex").slice(0, HASH_CHARS);
  return `${readable.slice(0, MAX_FOLDER - HASH_CHARS - HASHED.length)}${HASHED}${hash}`;
};

/**
 * The store folder of the Server `server` (ADR 0023): named from its origin, and an issuer's path, such as `https_id.example.com`, `http_127.0.0.1_8080` or `https_id.example.com_%2Frealms%2Fa`.
 * A name over 100 characters keeps a readable start and ends in `~` and a hash of the server; a readable name never holds `~`, so no two servers share one.
 */
export const serverFolder = (server: ServerId): string => {
  const url = new URL(server);
  const path = pathOf(url);
  return shortened(
    [
      url.protocol.slice(0, -1),
      hostFolder(url.hostname),
      ...(url.port === "" ? [] : [url.port]),
      ...(path === undefined ? [] : [path.replaceAll(SERVER_NOT_KEPT, percentEncodedChar)]),
    ].join("_"),
    server,
  );
};

/**
 * The folder of the Account `key` in its server's folder: ADR 0023's rule, with `.` encoded too, so no key gives `.`, `..` or the name of a file the server's folder holds, each of which has a dot.
 * Each UTF-8 byte of a character outside `a-z0-9-` is percent-encoded, and a name over 100 characters is shortened as a server folder's is.
 */
export const accountFolder = (key: string): string =>
  shortened(key.replaceAll(ACCOUNT_NOT_KEPT, percentEncodedBytes), key);

/** Whether a folder in a server's folder may be an Account's: every other entry there has a dot in its name. */
export const mayBeAccountFolder = (name: string): boolean => !name.includes(".");
