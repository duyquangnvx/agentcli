import type { CliError, EnvOrigin } from "../index.ts";
import { type Account, accountNamed } from "./account.ts";
import type { StorePlace } from "./store-place.ts";
import { expiryOf, openStore, type SignInExpiry, type StoreCall } from "./store.ts";

export type SignIn =
  | { readonly kind: "signed-in" }
  | { readonly kind: "expired"; readonly at: number };

const SIGNED_IN: SignIn = { kind: "signed-in" };

export const hasExpired = (expiresAt: number | undefined, now: number): boolean =>
  expiresAt !== undefined && now >= expiresAt;

/** Whether a stored Token Set is Signed In at `now`: its access token has not expired, or it holds a refresh token. */
export const signInOf = ({ expiresAt, refreshable }: SignInExpiry, now: number): SignIn =>
  expiresAt !== undefined && !refreshable && hasExpired(expiresAt, now)
    ? { kind: "expired", at: expiresAt }
    : SIGNED_IN;

/** A Token Variable with the token it holds. */
export interface TokenVariable {
  readonly variable: string;
  readonly token: string;
}

/** The Token Variable of the picked Server: `used` when its token is sent, `ignored` when only the Env File sets it while the environment picks the Server, `absent` when unset, and `none` when the Server has no Token Variable. */
export type EnvToken =
  | ({ readonly kind: "used" } & TokenVariable)
  | {
      readonly kind: "ignored";
      readonly variable: string;
      readonly envFile: string;
      readonly by: readonly string[];
    }
  | { readonly kind: "absent"; readonly variable: string }
  | { readonly kind: "none" };

export const NO_TOKEN: EnvToken = { kind: "none" };

/** How the Token Variable `variable`, `undefined` for a Server with none (ADR 0048), is read: its value `token` from `origin` is ignored when it comes from the Env File while the environment sets `by`, Server Variables to values other than the Env File's (ADR 0031). */
export interface TokenVariableRead {
  readonly variable: string | undefined;
  readonly token: string | undefined;
  readonly origin: EnvOrigin | undefined;
  readonly by: readonly string[];
}

export const envTokenOf = ({ variable, token, origin, by }: TokenVariableRead): EnvToken => {
  if (variable === undefined) return NO_TOKEN;
  if (token === undefined) return { kind: "absent", variable };
  return origin?.from === "env-file" && by.length > 0
    ? { kind: "ignored", variable, envFile: origin.path, by }
    : { kind: "used", variable, token };
};

/** A Token Set as the store lists it, without its tokens: its expiry and the scope it was granted. */
export interface StoredSignIn extends SignInExpiry {
  readonly scope?: string | undefined;
}

interface AccountSignIn extends Account, StoredSignIn {}

interface Unreadable {
  readonly kind: "unreadable";
  readonly error: CliError;
}

/** The Token Sets stored for a Server's Accounts, by key, or `unreadable`, with the store's TOKEN_STORE_UNREADABLE for the call as `error`, when a damaged Token Set keeps them from being listed. */
export type AccountSignIns =
  | { readonly kind: "accounts"; readonly accounts: readonly AccountSignIn[] }
  | Unreadable;

/** What a call may sign in with: the Token Variable's token, which wins over any stored Token Set, the Server's one Token Set on a CLI without Accounts, null when there is none, or its Accounts' Token Sets. */
export type SignIns =
  | ({ readonly kind: "token-variable" } & TokenVariable)
  | { readonly kind: "server"; readonly set: StoredSignIn | null }
  | AccountSignIns;

/** The call's `--account` value, and whether it reads, which may leave `--account` out when one Account is signed in, or changes an Account's data, which always names it (ADR 0027). */
export interface CallAs {
  readonly named: string | undefined;
  readonly acting: "read" | "change";
}

/** The decisions on a CLI with Accounts: one Account's stored Token Set, or a call that picks none. */
export type AccountDecision =
  | { readonly kind: "account"; readonly account: Account; readonly set: StoredSignIn }
  | { readonly kind: "signed-out"; readonly named: string | undefined }
  | Unreadable
  | {
      readonly kind: "account-required";
      readonly acting: CallAs["acting"];
      readonly signedIn: readonly Account[];
    }
  | {
      readonly kind: "account-ambiguous";
      readonly named: string;
      readonly candidates: readonly Account[];
    }
  | {
      readonly kind: "account-not-found";
      readonly named: string;
      readonly signedIn: readonly Account[];
    };

/**
 * Which sign-in a call uses: the Token Variable's token, the Server's stored Token Set on a CLI without Accounts, the stored Token Set of one Account on a CLI with them, or none, as nothing is stored.
 * The other kinds are a call that cannot pick one: `--account` beside the Token Variable, an Account not named where one must be, a value naming several or none of those signed in, or Accounts that cannot be listed.
 */
export type SignInDecision =
  | ({ readonly kind: "token-variable" } & TokenVariable)
  | { readonly kind: "token-set"; readonly set: StoredSignIn }
  | { readonly kind: "account-with-token"; readonly variable: string }
  | AccountDecision;

/** A decision that picks no sign-in, which the call fails with. */
export type Refused = Exclude<
  SignInDecision,
  { readonly kind: "token-variable" | "token-set" | "account" }
>;

const accountOf = ({ key, label }: Account): Account => ({ key, label });

const usingAccount = ({ key, label, ...set }: AccountSignIn): AccountDecision => ({
  kind: "account",
  account: { key, label },
  set,
});

const accountDecision = (
  accounts: readonly AccountSignIn[],
  { named, acting }: CallAs,
): AccountDecision => {
  const [only, ...others] = accounts;
  if (only === undefined) return { kind: "signed-out", named };
  const signedIn = accounts.map(accountOf);
  if (named === undefined) {
    return acting === "read" && others.length === 0
      ? usingAccount(only)
      : { kind: "account-required", acting, signedIn };
  }
  const found = accountNamed(accounts, named);
  switch (found.kind) {
    case "found":
      return usingAccount(found.account);
    case "ambiguous":
      return { kind: "account-ambiguous", named, candidates: found.candidates.map(accountOf) };
    case "none":
      return { kind: "account-not-found", named, signedIn };
  }
};

/** The one rule, applying ADRs 0027, 0031, 0032 and 0048, that says which sign-in a call uses from what was read. */
export function decideSignIn(signIns: AccountSignIns, as: CallAs): AccountDecision;
export function decideSignIn(signIns: SignIns, as: CallAs): SignInDecision;
export function decideSignIn(signIns: SignIns, as: CallAs): SignInDecision {
  switch (signIns.kind) {
    case "token-variable": {
      const { variable, token } = signIns;
      return as.named === undefined
        ? { kind: "token-variable", variable, token }
        : { kind: "account-with-token", variable };
    }
    case "server":
      return signIns.set === null
        ? { kind: "signed-out", named: as.named }
        : { kind: "token-set", set: signIns.set };
    case "accounts":
      return accountDecision(signIns.accounts, as);
    case "unreadable":
      return signIns;
  }
}

/** The Token Sets of the Accounts signed in to the Server at `place`, whatever the Token Variable holds. */
export async function readAccountSignIns<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
): Promise<AccountSignIns> {
  const store = openStore(place, call);
  const read = await store.listAccounts();
  return read.kind === "damaged"
    ? { kind: "unreadable", error: store.damaged() }
    : { kind: "accounts", accounts: read.accounts };
}

/** What the call may sign in with, reading the store at `place` only when `envToken` does not hand it the Token Variable's token. */
export async function readSignIns<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
  envToken: EnvToken,
): Promise<SignIns> {
  if (envToken.kind === "used") {
    return { kind: "token-variable", variable: envToken.variable, token: envToken.token };
  }
  if (place.accounts) return readAccountSignIns(place, call);
  const set = await openStore(place, call).tokens();
  return {
    kind: "server",
    set:
      set === null
        ? null
        : { ...expiryOf(set), ...(set.scope === undefined ? {} : { scope: set.scope }) },
  };
}
