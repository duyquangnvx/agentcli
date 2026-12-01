import { CliError, type Clock } from "../index.ts";
import type { Account } from "./account.ts";
import { checkRefresh, type Grant, type ProviderCall, type Refresh } from "./grant.ts";
import {
  openAccountStore,
  openStore,
  type SignInExpiry,
  type StoreAt,
  type StoredSet,
  type StoreUnavailable,
  type StoreWriter,
} from "./store.ts";

/** How close to `expiresAt` a stored access token is refreshed before it is sent. */
const REFRESH_MARGIN_S = 60;
const MS_PER_S = 1000;

export type SignIn =
  | { readonly kind: "signed-in" }
  | { readonly kind: "expired"; readonly at: number };

const SIGNED_IN: SignIn = { kind: "signed-in" };

const hasExpired = (expiresAt: number | undefined, now: number): boolean =>
  expiresAt !== undefined && now >= expiresAt;

export const signInOf = ({ expiresAt, refreshable }: SignInExpiry, now: number): SignIn =>
  expiresAt !== undefined && !refreshable && hasExpired(expiresAt, now)
    ? { kind: "expired", at: expiresAt }
    : SIGNED_IN;

// The kernel refuses a POST from plan before sending it: plan may only read (ADR 0001), so a refresh asked for there changes nothing.
const refusedInPlan = (error: unknown): boolean =>
  error instanceof CliError && error.code === "UNSAFE_METHOD_IN_PLAN";

/** What `ctx.auth` holds on a command that uses `auth`: its tokens, the values of `oauth()`'s `env` that picked the server, so the command calls that server's API too, and the Account the stored token signs in as on a CLI that signs in as several. */
export interface Auth<V = unknown> {
  /** A fresh access token to send, refreshed once within `REFRESH_MARGIN_S` of expiry; inside `plan`, which may only read, the token as it is. */
  token(): Promise<string>;
  /** The error to throw when the API answered 401 to `token`, the one `token()` returned for that request: `TOKEN_REJECTED` once a fresh set is stored, else `AUTH_REQUIRED`. */
  rejected(token: string): Promise<CliError>;
  readonly env: V;
  readonly account?: Account | undefined;
}

/** The failures `auth` raises, each made by the Resource's `fail` captured in `create`. */
interface AuthFailures {
  readonly signedOut: () => CliError;
  readonly signInAgain: () => CliError;
  readonly rejected: () => CliError;
  readonly unreadable: () => CliError;
  readonly busy: () => CliError;
  readonly unavailable: (problem: StoreUnavailable, cause?: unknown) => CliError;
}

/** The stored Token Set's tokens, and the scope it was granted as `create` left it, refreshed when due; undefined when the provider sent none. */
export interface StoredAuth {
  readonly tokens: Pick<Auth, "token" | "rejected">;
  readonly scope: string | undefined;
}

export interface StoredAuthOptions<F, T> {
  readonly at: StoreAt<F, T>;
  readonly account: Account | undefined;
  readonly grant: Grant<F, T>;
  readonly call: ProviderCall;
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
  readonly fail: AuthFailures;
}

/** `auth` for the Token Set in the store: refreshed under the lock, after reading it again, whenever it nears expiry. */
export async function storedAuth<F, T>({
  at,
  account,
  grant,
  call,
  clock,
  signal,
  log,
  fail,
}: StoredAuthOptions<F, T>): Promise<StoredAuth> {
  const checkedGrant = checkRefresh(grant, call, clock);
  const store =
    account === undefined
      ? openStore(at, fail, { clock, signal, log })
      : openAccountStore(at, account, fail, { clock, signal, log });
  type Stored = StoredSet<T>;
  type Writer = StoreWriter<F, T>;
  // A token that lives less than twice the margin is refreshed halfway, not on every call.
  const marginOf = ({ expiresAt, issuedAt }: Stored & { expiresAt: number }): number =>
    issuedAt === undefined
      ? REFRESH_MARGIN_S * MS_PER_S
      : Math.min(REFRESH_MARGIN_S * MS_PER_S, (expiresAt - issuedAt) / 2);
  const nearExpiry = (set: Stored): boolean =>
    set.expiresAt !== undefined &&
    clock.now() >= set.expiresAt - marginOf({ ...set, expiresAt: set.expiresAt });

  /** Clears the set, so that the `login` the error names starts a new flow. */
  const signOut = async (writer: Writer): Promise<CliError> => {
    await writer.clearTokens();
    return fail.signInAgain();
  };

  /** For `token()`, which may run inside a dry run's plan: it never clears the store, and leaves that to the next call's `create`. */
  const keepStore = async (): Promise<CliError> => fail.signInAgain();

  const refreshingOf = async (stored: Stored): Promise<Refresh<T> | undefined | null> => {
    if (!checkedGrant.refreshes || stored.refreshToken === undefined) return undefined;
    const completed = await store.complete(stored);
    if (completed.kind === "unreachable")
      throw fail.unavailable({ in: "credential-store", reason: completed.reason });
    if (completed.kind === "missing") return null;
    return checkedGrant.refresher(completed.set);
  };

  /** Under the lock: a new set from `refresh`, stored; `end` is the failure for a refresh token the provider no longer takes. */
  const refreshed = async (
    refresh: Refresh<T>,
    afterRejection: boolean,
    writer: Writer,
    end: (writer: Writer) => Promise<CliError>,
  ): Promise<Stored> => {
    const answer = await refresh(afterRejection);
    if (answer.kind === "invalid-grant") throw await end(writer);
    return writer.writeTokens(answer.set);
  };

  /** Under the lock: `stored` refreshed, or as it is inside plan, which sends the token it has. */
  const renewed = async (
    stored: Stored,
    refreshing: Refresh<T>,
    writer: Writer,
    end: (writer: Writer) => Promise<CliError>,
  ): Promise<Stored> => {
    try {
      return await refreshed(refreshing, false, writer, end);
    } catch (error) {
      if (refusedInPlan(error)) return stored;
      throw error;
    }
  };

  /** Under the lock, after reading the set again: one that is not near expiry, refreshed when it must be. */
  const fresh = (end: (writer: Writer) => Promise<CliError>): Promise<Stored> =>
    store.locked(async (writer) => {
      const stored = await store.tokens();
      if (stored === null) throw fail.signedOut();
      if (!nearExpiry(stored)) return stored;
      const refreshing = await refreshingOf(stored);
      if (refreshing === null) throw await end(writer);
      if (refreshing !== undefined) return renewed(stored, refreshing, writer, end);
      if (hasExpired(stored.expiresAt, clock.now())) throw await end(writer);
      return stored;
    });

  const first = await store.tokens();
  if (first === null) throw fail.signedOut();
  let current = nearExpiry(first) ? await fresh(signOut) : first;
  // The set each token this call handed out came from, so a rejection is judged against that set, not whichever is current.
  const setOf = new Map<string, string>();
  const tokens: StoredAuth["tokens"] = {
    token: async () => {
      if (nearExpiry(current)) current = await fresh(keepStore);
      setOf.set(current.accessToken, current.id);
      return current.accessToken;
    },
    rejected: async (token) => {
      const sentFrom = setOf.get(token);
      if (sentFrom === undefined) {
        throw new Error(
          "rejected() was given a token that ctx.auth.token() did not return in this call.",
        );
      }
      return store.locked(async (writer) => {
        const stored = await store.tokens();
        if (stored === null) return fail.signedOut();
        if (stored.id !== sentFrom) return fail.rejected();
        // A token rejected right after a refresh for a rejection is revoked or never valid; another refresh would loop.
        if (stored.afterRejection) return signOut(writer);
        const refreshing = await refreshingOf(stored);
        if (refreshing === undefined || refreshing === null) return signOut(writer);
        current = await refreshed(refreshing, true, writer, signOut);
        return fail.rejected();
      });
    },
  };
  return { tokens, scope: current.scope };
}
