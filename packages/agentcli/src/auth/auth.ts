import { CliError, type Clock, type CtxFetch } from "../index.ts";
import { openStore, type StoreAt, type StoreWriter, type TokenSet } from "./store.ts";
import { type RefreshClient, refreshTokenSet } from "./token-endpoint.ts";

/** How close to `expiresAt` a stored access token is refreshed before it is sent. */
const REFRESH_MARGIN_S = 60;
const MS_PER_S = 1000;

// The kernel refuses a POST from plan before sending it: plan may only read (ADR 0001), so a refresh asked for there changes nothing.
const refusedInPlan = (error: unknown): boolean =>
  error instanceof CliError && error.code === "UNSAFE_METHOD_IN_PLAN";

/** How a command gets the token to send and the error for one the API rejected. */
export interface Tokens {
  /** A fresh access token to send, refreshed once within `REFRESH_MARGIN_S` of expiry; inside `plan`, which may only read, the token as it is. */
  token(): Promise<string>;
  /** The error to throw when the API answered 401 to `token`, the one `token()` returned for that request: `TOKEN_REJECTED` once a fresh set is stored, else `AUTH_REQUIRED`. */
  rejected(token: string): Promise<CliError>;
}

/** What `ctx.auth` holds on a command that uses `auth`: its tokens, and the values of `oauth()`'s `env` that picked the server, so the command calls that server's API too. */
export interface Auth<V = unknown> extends Tokens {
  readonly env: V;
}

/** The failures `auth` raises, each made by the Resource's `fail` captured in `create`. */
interface AuthFailures {
  readonly signedOut: () => CliError;
  readonly signInAgain: () => CliError;
  readonly rejected: () => CliError;
  readonly unreadable: () => CliError;
  readonly busy: () => CliError;
  readonly invalid: (oauthError: string | undefined, hint?: string) => CliError;
}

export interface StoredAuthOptions {
  readonly at: StoreAt;
  readonly clientId: string;
  readonly fetch: CtxFetch;
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly fail: AuthFailures;
}

/** `auth` for the Token Set in the store: refreshed under the lock, after reading it again, whenever it nears expiry. */
export async function storedAuth({
  at,
  clientId,
  fetch,
  clock,
  signal,
  fail,
}: StoredAuthOptions): Promise<Tokens> {
  const provider = { fetch, clock, invalid: fail.invalid };
  const store = openStore(at, fail, { clock, signal });
  // A token that lives less than twice the margin is refreshed halfway, not on every call.
  const marginOf = ({ expiresAt, issuedAt }: TokenSet & { expiresAt: number }): number =>
    issuedAt === undefined
      ? REFRESH_MARGIN_S * MS_PER_S
      : Math.min(REFRESH_MARGIN_S * MS_PER_S, (expiresAt - issuedAt) / 2);
  const nearExpiry = (set: TokenSet): boolean =>
    set.expiresAt !== undefined &&
    clock.now() >= set.expiresAt - marginOf({ ...set, expiresAt: set.expiresAt });
  const expired = (set: TokenSet): boolean =>
    set.expiresAt !== undefined && clock.now() >= set.expiresAt;

  /** Clears the set, so that the `login` the error names starts a new flow. */
  const signOut = async (writer: StoreWriter): Promise<CliError> => {
    await writer.clearTokens();
    return fail.signInAgain();
  };

  /** For `token()`, which may run inside a dry run's plan: it never clears the store, and leaves that to the next call's `create`. */
  const keepStore = async (): Promise<CliError> => fail.signInAgain();

  /** Under the lock: a new set for `refreshToken`, stored; `end` is the failure for one the provider no longer takes. */
  const refreshed = async (
    stored: TokenSet,
    refreshToken: string,
    afterRejection: boolean,
    writer: StoreWriter,
    end: (writer: StoreWriter) => Promise<CliError>,
  ): Promise<TokenSet> => {
    const client: RefreshClient = { clientId, endpoints: stored.endpoints };
    const answer = await refreshTokenSet(provider, client, refreshToken, afterRejection);
    if (answer.kind === "invalid-grant") throw await end(writer);
    await writer.writeTokens(answer.set);
    return answer.set;
  };

  /** Under the lock: `stored` refreshed, or as it is inside plan, which sends the token it has. */
  const renewed = async (
    stored: TokenSet,
    refreshToken: string,
    writer: StoreWriter,
    end: (writer: StoreWriter) => Promise<CliError>,
  ): Promise<TokenSet> => {
    try {
      return await refreshed(stored, refreshToken, false, writer, end);
    } catch (error) {
      if (refusedInPlan(error)) return stored;
      throw error;
    }
  };

  /** Under the lock, after reading the set again: one that is not near expiry, refreshed when it must be. */
  const fresh = (end: (writer: StoreWriter) => Promise<CliError>): Promise<TokenSet> =>
    store.locked(async (writer) => {
      const stored = await store.tokens();
      if (stored === null) throw fail.signedOut();
      if (!nearExpiry(stored)) return stored;
      if (stored.refreshToken !== undefined) {
        return renewed(stored, stored.refreshToken, writer, end);
      }
      if (expired(stored)) throw await end(writer);
      return stored;
    });

  const first = await store.tokens();
  if (first === null) throw fail.signedOut();
  let current = nearExpiry(first) ? await fresh(signOut) : first;
  // The set each token this call handed out came from, so a rejection is judged against that set, not whichever is current.
  const setOf = new Map<string, string>();
  return {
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
        if (stored.afterRejection || stored.refreshToken === undefined) return signOut(writer);
        current = await refreshed(stored, stored.refreshToken, true, writer, signOut);
        return fail.rejected();
      });
    },
  };
}
