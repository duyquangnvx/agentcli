import { z } from "zod";

import type { ProviderCall } from "./grant.ts";
import { shortened } from "./server.ts";

/** One identity a CLI signs in as on one server: `key`, what the provider says it signed in as, names it in `--account` and its store folder, and `label` is what a person reads. */
export interface Account {
  readonly key: string;
  readonly label: string;
}

/** What `identify` calls the provider or its API with: `ctx.fetch`, the provider errors a Grant throws, and the values of `oauth()`'s `env` that picked the server. */
export interface IdentifyContext<V> extends Pick<
  ProviderCall,
  "fetch" | "invalid" | "unavailable"
> {
  readonly env: V;
}

/** Says which Account `token`, an access token just issued, signs in as. */
export type Identify<V> = (token: string, ctx: IdentifyContext<V>) => Promise<Account>;

const LONE_SURROGATE = /\p{Cs}/u;

export const AccountSchema: z.ZodType<Account> = z.object({
  key: z
    .string()
    .min(1)
    .refine((key) => !LONE_SURROGATE.test(key)),
  label: z.string(),
});

const NOT_KEPT = /[^a-z0-9-]/gu;
const HEX = 16;
const BYTE_DIGITS = 2;

const percentEncoded = (char: string): string =>
  [...new TextEncoder().encode(char)]
    .map((byte) => `%${byte.toString(HEX).toUpperCase().padStart(BYTE_DIGITS, "0")}`)
    .join("");

/**
 * The folder of the Account `key` in its server's folder: ADR 0023's rule, with `.` encoded too, so no key gives `.`, `..` or the name of a file the server's folder holds, each of which has a dot.
 * Each UTF-8 byte of a character outside `a-z0-9-` is percent-encoded, and a name over 100 characters is shortened as a server folder's is.
 */
export const accountFolder = (key: string): string =>
  shortened(key.replaceAll(NOT_KEPT, percentEncoded), key);

const listedAs = (accounts: readonly Account[]): string =>
  accounts.map(({ key, label }) => `${key} (${label})`).join(", ");

/** Names the Accounts signed in on `server` for a message, as `signed in as UCx (Label), …`. */
export const signedInAs = (accounts: readonly Account[], server: string): string =>
  accounts.length === 0
    ? `no Account is signed in to ${server}`
    : `signed in to ${server} as ${listedAs(accounts)}`;

export const accountsDetails = (
  accounts: readonly Account[],
): { readonly accounts: readonly Account[] } => ({
  accounts: accounts.map(({ key, label }) => ({ key, label })),
});

interface AccountFailure {
  readonly message: string;
  readonly hint: string;
  readonly details: { readonly accounts: readonly Account[] };
}

/** The ACCOUNT_AMBIGUOUS message, hint and details for `--account <value>` naming each of `candidates` on `server`. */
export const ambiguous = (
  value: string,
  server: string,
  candidates: readonly Account[],
): AccountFailure => ({
  message: `--account ${value} names several Accounts signed in to ${server}: ${listedAs(candidates)}.`,
  hint: "Run it again with --account <key>, the key of one of them.",
  details: accountsDetails(candidates),
});

export const notFound = (
  value: string,
  server: string,
  signedIn: readonly Account[],
): AccountFailure => ({
  message: `--account ${value} names no Account ${signedInAs(signedIn, server)}.`,
  hint: "Run it again with --account set to the key or label of one of them, or sign in another.",
  details: accountsDetails(signedIn),
});

/** The hint of ACCOUNT_REQUIRED, whose message lists the Accounts signed in. */
export const NAME_AN_ACCOUNT =
  "Run it again with --account <key>, one of the keys above, or its label.";

export type AccountNamed =
  | { readonly kind: "found"; readonly account: Account }
  | { readonly kind: "ambiguous"; readonly candidates: readonly Account[] }
  | { readonly kind: "none" };

/** `text` as a name a person reads compares in any case (ADR 0032). */
export const folded = (text: string): string => text.normalize("NFC").toLowerCase();

/** The Account `--account <value>` names among `signedIn`: by its key, matched exactly, or by its label, matched in any case and Unicode normalization form, an empty label never matching. */
export const accountNamed = (signedIn: readonly Account[], value: string): AccountNamed => {
  const wanted = folded(value);
  const candidates = signedIn.filter(
    ({ key, label }) => key === value || (label !== "" && folded(label) === wanted),
  );
  const [only] = candidates;
  if (only === undefined) return { kind: "none" };
  return candidates.length === 1
    ? { kind: "found", account: only }
    : { kind: "ambiguous", candidates };
};

/** Whether a folder in a server's folder may be an Account's: every other entry there has a dot in its name. */
export const mayBeAccountFolder = (name: string): boolean => !name.includes(".");
