import type { Context } from "../index.ts";
import { type Account, AccountSchema } from "./account.ts";
import type { LoginErrors } from "./errors.ts";
import { type ProviderCall, providerCall, type TokenSet } from "./grant.ts";
import type { PickedServer } from "./server-picked.ts";
import { signInOf } from "./signed-in.ts";
import { expiryOf, openStore, type ServerStore, type ServerWriter, storeCall } from "./store.ts";

/** What `login` gives a sign-in of its call: the clock, signal, log and `fetch` it acts with, `fail` for the codes it declares, and the Server it signs in to. */
export type SignInCall<F, T> = Pick<
  Context<LoginErrors>,
  "clock" | "signal" | "log" | "fetch" | "fail"
> & { readonly server: PickedServer<F, T> };

/** The Server's store as a sign-in uses it: `call` reaches the provider, and `isSignedIn` says a stored Token Set already signs in, which on a CLI with Accounts it never says, as another Account may be meant. */
export interface SignInStore<F, T> extends ServerStore<F, T> {
  readonly call: ProviderCall;
  isSignedIn(): Promise<boolean>;
}

/** Opens the store of `call`'s Server for a sign-in; a store that cannot be read names `logoutLine` of its Account, or of the Server for none. */
export const signInStore = <F, T>(
  call: SignInCall<F, T>,
  logoutLine: (account: string | undefined) => string,
): SignInStore<F, T> => {
  const store = openStore(
    call.server.store,
    storeCall(call, { command: "login", fail: call.fail, logoutLine }),
  );
  const isSignedIn = async (): Promise<boolean> => {
    if (call.server.identify !== undefined) return false;
    const stored = await store.tokens();
    return stored !== null && signInOf(expiryOf(stored), call.clock.now()).kind === "signed-in";
  };
  return {
    ...store,
    call: providerCall(
      call.fetch,
      (message, options) => call.fail("AUTH_PROVIDER_INVALID", message, options),
      () => store.damaged(),
    ),
    isSignedIn,
  };
};

export type SignInStep = "start" | "poll" | "listen" | "signed-in";

export interface SignedIn {
  readonly kind: "signed-in";
  readonly account?: Account | undefined;
}

/** Where the Operator signs in: a code to enter at `verificationUri`, or `authorizationUrl` to open in a browser; `expiresAt` is ISO 8601. */
export type Prompt =
  | {
      readonly userCode: string;
      readonly verificationUri: string;
      readonly verificationUriComplete?: string;
      readonly expiresAt: string;
    }
  | { readonly authorizationUrl: string; readonly expiresAt: string };

export type Settled = SignedIn | { readonly kind: "pending"; readonly prompt: Prompt };

/**
 * Signing in with one Grant, for one call of `login`. `planned` reads, for `plan`, the step `settle` takes; `settle` takes it, waiting up to the call's wait for the Operator,
 * and answers signed in, or the prompt the next call waits on. Each failure is one of `LoginErrors` or the framework's.
 */
export interface GrantSignIn {
  planned(): Promise<SignInStep>;
  settle(step: SignInStep): Promise<Settled>;
}

/** A signal that never aborts: storing a Token Set the provider issued goes on after a cancel, as its code is spent. */
export const STORING_OUTLIVES_CANCEL: AbortSignal = new AbortController().signal;

/** Stores `set` under the Server's lock: for the Account it signs in as, which the Server's `identify` names, on a CLI with Accounts, else for the Server. */
export const finishSignIn = async <F, T>(
  { identify }: PickedServer<F, T>,
  call: ProviderCall,
  writer: Pick<ServerWriter<F, T>, "writeTokens">,
  set: TokenSet<T>,
): Promise<SignedIn> => {
  if (identify === undefined) {
    await writer.writeTokens(set);
    return { kind: "signed-in" };
  }
  const parsed = AccountSchema.safeParse(await identify(set.accessToken, call));
  if (!parsed.success) throw call.invalid();
  await writer.writeTokens(set, parsed.data);
  return { kind: "signed-in", account: parsed.data };
};
