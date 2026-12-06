import { type Account, accountNamed } from "./account.ts";
import type { EnvToken } from "./server-picked.ts";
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

/** A Token Set as the store lists it, without its tokens: its expiry and the scope it was granted. */
export interface StoredSignIn extends SignInExpiry {
  readonly scope?: string | undefined;
}

interface AccountSignIn extends Account, StoredSignIn {}

/** The Token Sets stored for the call's Server: its one on a CLI without Accounts, null when there is none, or one per Account by key; `unreadable` when a damaged Token Set keeps the Accounts from being listed. */
export type StoredSignIns =
  | { readonly kind: "server"; readonly set: StoredSignIn | null }
  | { readonly kind: "accounts"; readonly accounts: readonly AccountSignIn[] }
  | { readonly kind: "unreadable" };

/** What a call may sign in with: the Token Variable's token, which wins over any stored Token Set, or the Token Sets stored. */
export type SignIns =
  | { readonly kind: "token-variable"; readonly variable: string; readonly token: string }
  | StoredSignIns;

/**
 * Which sign-in a call uses: the Token Variable's token, the Server's stored Token Set on a CLI without Accounts, the stored Token Set of one Account on a CLI with them, or none, as nothing is stored.
 * The other kinds are a call that cannot pick one: `--account` beside the Token Variable, an Account not named where one must be, a value naming several or none of those signed in, or Accounts that cannot be listed.
 */
export type SignInDecision =
  | { readonly kind: "token-variable"; readonly variable: string; readonly token: string }
  | { readonly kind: "token-set"; readonly set: StoredSignIn }
  | { readonly kind: "account"; readonly account: Account; readonly set: StoredSignIn }
  | { readonly kind: "signed-out"; readonly named: string | undefined }
  | { readonly kind: "unreadable" }
  | { readonly kind: "account-with-token"; readonly variable: string }
  | { readonly kind: "account-required"; readonly signedIn: readonly Account[] }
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

/** A decision that picks no sign-in, which the call fails with. */
export type Refused = Exclude<
  SignInDecision,
  { readonly kind: "token-variable" | "token-set" | "account" }
>;

export type StoredDecision = Exclude<
  SignInDecision,
  { readonly kind: "token-variable" | "account-with-token" }
>;

/** The call's `--account` value, and whether it reads, which may leave `--account` out when one Account is signed in, or changes an Account's data, which always names it (ADR 0027). */
export interface CallAs {
  readonly named: string | undefined;
  readonly acting: "read" | "change";
}

const accountOf = ({ key, label }: Account): Account => ({ key, label });

const usingAccount = ({ key, label, ...set }: AccountSignIn): StoredDecision => ({
  kind: "account",
  account: { key, label },
  set,
});

const accountDecision = (
  accounts: readonly AccountSignIn[],
  { named, acting }: CallAs,
): StoredDecision => {
  const [only, ...others] = accounts;
  if (only === undefined) return { kind: "signed-out", named };
  const signedIn = accounts.map(accountOf);
  if (named === undefined) {
    return acting === "read" && others.length === 0
      ? usingAccount(only)
      : { kind: "account-required", signedIn };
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

/** The one rule, applying ADRs 0027, 0031, 0032 and 0048, that says which sign-in a call uses from what `readSignIns` read. */
export function decideSignIn(signIns: StoredSignIns, as: CallAs): StoredDecision;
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

const readStored = async <F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
): Promise<StoredSignIns> => {
  const store = openStore(place, call);
  if (!place.accounts) {
    const set = await store.tokens();
    return {
      kind: "server",
      set:
        set === null
          ? null
          : { ...expiryOf(set), ...(set.scope === undefined ? {} : { scope: set.scope }) },
    };
  }
  const read = await store.listAccounts();
  if (read.kind === "damaged") return { kind: "unreadable" };
  return {
    kind: "accounts",
    accounts: read.accounts,
  };
};

/** What the call may sign in with, reading the store at `place` only when `envToken` does not hand it the Token Variable's token; without `envToken`, only the store, as `logout` signs out of it whatever the Token Variable holds. */
export function readSignIns<F, T>(place: StorePlace<F, T>, call: StoreCall): Promise<StoredSignIns>;
export function readSignIns<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
  envToken: EnvToken,
): Promise<SignIns>;
export async function readSignIns<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
  envToken?: EnvToken,
): Promise<SignIns> {
  if (envToken?.kind === "used") {
    return { kind: "token-variable", variable: envToken.variable, token: envToken.token };
  }
  return readStored(place, call);
}
