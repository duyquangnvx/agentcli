import { CliError, type Clock, type CtxFetch } from "@duyquangnvx/agentcli";
import { clearTokenSet, readTokenSet, type TokenSet, withLock, writeTokenSet } from "./store.ts";
import { type RefreshClient, refreshTokenSet } from "./token-endpoint.ts";

/** How close to `expiresAt` a stored access token is refreshed before it is sent. */
export const REFRESH_MARGIN_S = 60;
const MS_PER_S = 1000;

// The kernel refuses a POST from plan before sending it: plan may only read (ADR 0001), so a refresh asked for there changes nothing.
const refusedInPlan = (error: unknown): boolean =>
  error instanceof CliError && error.code === "UNSAFE_METHOD_IN_PLAN";

/** What `ctx.auth` holds on a command that uses `auth`. */
export interface Auth {
  /** A fresh access token to send, refreshed once within `REFRESH_MARGIN_S` of expiry; inside `plan`, which may only read, the token as it is. */
  token(): Promise<string>;
  /** The error to throw when the API answered 401 to that token: `TOKEN_REJECTED` once a fresh one is stored, else `AUTH_REQUIRED`. */
  rejected(): Promise<CliError>;
}

/** The failures `auth` raises, each made by the Resource's `fail` captured in `create`. */
export interface AuthFailures {
  readonly signedOut: () => CliError;
  readonly signInAgain: () => CliError;
  readonly rejected: () => CliError;
  readonly unreadable: () => CliError;
  readonly busy: () => CliError;
  readonly invalid: (oauthError: string | undefined) => CliError;
}

export interface StoredAuthOptions {
  readonly dir: string;
  readonly client: RefreshClient;
  readonly fetch: CtxFetch;
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly fail: AuthFailures;
}

/** `auth` for the Token Set in the store: refreshed under the lock, after reading it again, whenever it nears expiry. */
export async function storedAuth({
  dir,
  client,
  fetch,
  clock,
  signal,
  fail,
}: StoredAuthOptions): Promise<Auth> {
  const provider = { fetch, clock, invalid: fail.invalid };
  const read = () => readTokenSet(dir, fail.unreadable);
  const locked = <T>(work: () => Promise<T>): Promise<T> =>
    withLock(dir, { clock, signal, busy: fail.busy, unreadable: fail.unreadable }, work);
  const nearExpiry = (set: TokenSet): boolean =>
    set.expiresAt !== undefined && clock.now() >= set.expiresAt - REFRESH_MARGIN_S * MS_PER_S;
  const expired = (set: TokenSet): boolean =>
    set.expiresAt !== undefined && clock.now() >= set.expiresAt;

  /** Clears the set, so that the `login` the error names starts a new flow. Call it under the lock. */
  const signOut = async (): Promise<CliError> => {
    await clearTokenSet(dir, fail.unreadable);
    return fail.signInAgain();
  };

  /** Under the lock: a new set for `refreshToken`, stored. */
  const refreshed = async (refreshToken: string, afterRejection: boolean): Promise<TokenSet> => {
    const answer = await refreshTokenSet(provider, client, refreshToken, afterRejection);
    if (answer.kind === "invalid-grant") throw await signOut();
    await writeTokenSet(dir, answer.set, fail.unreadable);
    return answer.set;
  };

  /** Under the lock: `stored` refreshed, or as it is inside plan, which sends the token it has. */
  const renewed = async (stored: TokenSet, refreshToken: string): Promise<TokenSet> => {
    try {
      return await refreshed(refreshToken, false);
    } catch (error) {
      if (refusedInPlan(error)) return stored;
      throw error;
    }
  };

  /** Under the lock, after reading the set again: one that is not near expiry, refreshed when it must be. */
  const fresh = (): Promise<TokenSet> =>
    locked(async () => {
      const stored = await read();
      if (stored === null) throw fail.signedOut();
      if (!nearExpiry(stored)) return stored;
      if (stored.refreshToken !== undefined) return renewed(stored, stored.refreshToken);
      if (expired(stored)) throw await signOut();
      return stored;
    });

  const first = await read();
  if (first === null) throw fail.signedOut();
  let current = nearExpiry(first) ? await fresh() : first;
  return {
    token: async () => {
      if (nearExpiry(current)) current = await fresh();
      return current.accessToken;
    },
    rejected: () =>
      locked(async () => {
        const stored = await read();
        if (stored === null) return fail.signedOut();
        if (stored.accessToken !== current.accessToken) {
          current = stored;
          return fail.rejected();
        }
        // A token rejected right after a refresh for a rejection is revoked or never valid; another refresh would loop.
        if (stored.afterRejection || stored.refreshToken === undefined) return signOut();
        current = await refreshed(stored.refreshToken, true);
        return fail.rejected();
      }),
  };
}
