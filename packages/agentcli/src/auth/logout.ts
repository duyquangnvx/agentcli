import { z } from "zod";

import {
  CliError,
  type Command,
  type Context,
  defineCommand,
  defineResource,
  type Resource,
  type ResourceContext,
} from "../index.ts";
import {
  type Account,
  accountsDetails,
  ambiguous,
  NAME_AN_ACCOUNT,
  signedInAs,
} from "./account.ts";
import { ACCOUNT_ERRORS, AUTH_ERRORS } from "./errors.ts";
import { type ProviderCall, providerCall, type TokenSet } from "./grant.ts";
import type { PickedServer, ServerResource } from "./server-picked.ts";
import { decideSignIn, readSignIns } from "./signed-in.ts";
import {
  openStore,
  type StoreCall,
  storeCall,
  type StoredSet,
  type StoreFile,
  type TokenStore,
} from "./store.ts";

const STORE_ERRORS = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
} as const;
type StoreErrors = typeof STORE_ERRORS;

const ACCOUNT_KEY_ERRORS = {
  ...STORE_ERRORS,
  ACCOUNT_REQUIRED: ACCOUNT_ERRORS.ACCOUNT_REQUIRED,
  ACCOUNT_AMBIGUOUS: ACCOUNT_ERRORS.ACCOUNT_AMBIGUOUS,
} as const;

export interface LogoutOptions<F, T> {
  readonly server: ServerResource<F, T>;
  readonly accounts: boolean;
}

const Plan = z.object({
  account: z.string().optional().describe("The Account logout would sign out"),
  revoke: z.boolean().describe("Whether logout would ask the provider to revoke the stored token"),
  clear: z.boolean().describe("Whether there is a stored sign-in or pending flow to clear"),
});
type Plan = z.infer<typeof Plan>;

const Logout = z.object({
  revoked: z.boolean().describe("Whether the provider confirmed it revoked the stored token"),
  cleared: z
    .boolean()
    .describe(
      "Whether a stored sign-in or pending flow was cleared; false when already signed out",
    ),
});
type Logout = z.input<typeof Logout>;

const AccountInput = z.object({
  account: z
    .string()
    .min(1)
    .optional()
    .describe("The Account to sign out, by the key or label status lists"),
});

const stored = (file: StoreFile<unknown>): boolean => file.kind !== "absent";

/** The token to revoke: only from a whole store, since a damaged file beside a valid one means the store cannot be trusted. */
const revocable = <T>(
  tokens: StoreFile<StoredSet<T>>,
  device: StoreFile<unknown>,
): StoredSet<T> | undefined =>
  tokens.kind === "found" && device.kind !== "damaged" ? tokens.value : undefined;

const withoutRefreshToken = <T>({ refreshToken: _unread, ...rest }: StoredSet<T>): TokenSet<T> =>
  rest;

/** The command line of `logout` for a call, signing out `key`'s Account, or the Server's one sign-in for none, as a store's unreadable error names it. */
export const logoutLineOf =
  (logout: Command, ctx: Pick<ResourceContext, "commandLine">) =>
  (key?: string): string =>
    ctx.commandLine(logout, key === undefined ? {} : { account: key });

const accountRequired = (
  ctx: Pick<ResourceContext<typeof ACCOUNT_KEY_ERRORS>, "fail"> & {
    readonly server: { readonly url: string };
  },
  signedIn: readonly Account[],
) =>
  ctx.fail(
    "ACCOUNT_REQUIRED",
    `logout signs out one Account, named with --account; ${signedInAs(signedIn, ctx.server.url)}.`,
    { hint: NAME_AN_ACCOUNT, details: accountsDetails(signedIn) },
  );

const logoutCall = (
  ctx: Pick<ResourceContext<StoreErrors>, "fail" | "clock" | "signal" | "log">,
): StoreCall => storeCall(ctx, { command: "logout", fail: ctx.fail });

function accountKey<F, T>(
  server: ServerResource<F, T>,
  accounts: boolean,
): Resource<
  string | undefined,
  object,
  Partial<typeof ACCOUNT_KEY_ERRORS>,
  { account?: string | undefined }
> {
  if (!accounts) return defineResource({ create: (): undefined => undefined });
  return defineResource({
    input: AccountInput,
    requiredOn: { account: ["write", "destructive"] },
    uses: { server },
    errors: ACCOUNT_KEY_ERRORS,
    create: async (ctx): Promise<string> => {
      const named = ctx.input.account;
      const call = logoutCall(ctx);
      const decision = decideSignIn(await readSignIns(ctx.server.store, call), {
        named,
        acting: "change",
      });
      switch (decision.kind) {
        case "account":
          return decision.account.key;
        case "account-ambiguous": {
          const { message, ...options } = ambiguous(
            decision.named,
            ctx.server.url,
            decision.candidates,
          );
          throw ctx.fail("ACCOUNT_AMBIGUOUS", message, options);
        }
        case "account-required":
          throw accountRequired(ctx, decision.signedIn);
        case "account-not-found":
          return decision.named;
        case "signed-out":
          if (decision.named === undefined) throw accountRequired(ctx, []);
          return decision.named;
        case "unreadable":
          if (named === undefined) throw openStore(ctx.server.store, call).damaged();
          return named;
        case "token-set":
          throw new Error(
            "A CLI with Accounts lists a Token Set per Account, never one for its Server.",
          );
      }
    },
  });
}

export function logoutCommand<F, T>({ server, accounts }: LogoutOptions<F, T>): Command {
  type Ctx = Context<StoreErrors> & { readonly server: PickedServer<F, T> };

  const revocationOf = (
    ctx: Ctx,
    set: TokenSet<T> | undefined,
  ): ((call: ProviderCall) => Promise<void>) | undefined =>
    set === undefined ? undefined : ctx.server.grant.revocation?.(set);

  type Store = TokenStore<F, T, unknown>;
  type Clear = () => Promise<(string | null)[]>;

  interface SignedOut {
    readonly store: Store;
    readonly flows: boolean;
    locked<R>(work: (clear: Clear) => Promise<R>): Promise<R>;
  }

  const signedOutOf = (ctx: Ctx, key: string | undefined): SignedOut => {
    if (key === undefined) {
      const store = openStore(ctx.server.store, logoutCall(ctx));
      return {
        store,
        flows: true,
        locked: (work) =>
          store.locked((writer) =>
            work(async () => [
              await writer.clearTokens(),
              await writer.flows.clearDevice(),
              await writer.flows.clearLoopback(),
            ]),
          ),
      };
    }
    const store = openStore(ctx.server.store, logoutCall(ctx), key);
    return {
      store,
      flows: false,
      locked: (work) => store.locked((writer) => work(async () => [await writer.clearTokens()])),
    };
  };

  const revocationIn = async (
    ctx: Ctx,
    store: Store,
    tokens: StoreFile<StoredSet<T>>,
    device: StoreFile<unknown>,
  ): Promise<((call: ProviderCall) => Promise<void>) | undefined> => {
    const set = revocable(tokens, device);
    if (set === undefined) return undefined;
    const completed = await store.complete(set);
    if (completed.kind === "complete") return revocationOf(ctx, completed.set);
    if (completed.kind === "unreachable") {
      ctx.log(
        `Could not read the refresh token from ${completed.store}: ${completed.reason}. Only the access token can be revoked.`,
      );
    }
    return revocationOf(ctx, withoutRefreshToken(set));
  };

  /** Runs the Device Grant's revocation; a failure is logged, since clearing the store signs out either way. */
  const revoke = async (
    ctx: Ctx,
    store: Store,
    revocation: (call: ProviderCall) => Promise<void>,
  ): Promise<boolean> => {
    const call = providerCall(
      ctx.fetch,
      (message, options) => new CliError("AUTH_PROVIDER_INVALID", message, options),
      () => store.damaged(),
    );
    try {
      await revocation(call);
      return true;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      ctx.log(`The provider did not revoke the token: ${error.message}`);
    }
    return false;
  };

  return defineCommand({
    description: accounts
      ? "Sign out one Account: ask the provider to revoke its stored token when it supports revocation, then clear its stored sign-in."
      : "Sign out: ask the provider to revoke the stored token when it supports revocation, then clear the stored sign-in and any pending flow.",
    effect: "write",
    input: z.object({}),
    output: Logout,
    uses: { server, accountKey: accountKey(server, accounts) },
    errors: STORE_ERRORS,
    plan: async (_input, ctx): Promise<Plan> => {
      const key = ctx.accountKey;
      const named = key === undefined ? {} : { account: key };
      const { store, flows } = signedOutOf(ctx, key);
      const { folder, tokens, device, loopback, lockDamaged } = await store.inspect();
      if (folder !== "folder") return { ...named, revoke: false, clear: folder === "other" };
      return {
        ...named,
        revoke: (await revocationIn(ctx, store, tokens, device)) !== undefined,
        clear: stored(tokens) || (flows && (stored(device) || stored(loopback))) || lockDamaged,
      };
    },
    apply: async ({ account }, ctx): Promise<Logout> => {
      const signedOut = signedOutOf(ctx, account);
      const { store, flows } = signedOut;
      const { folder, lockDamaged } = await store.inspect();
      if (folder === "absent") return { revoked: false, cleared: false };
      const movedAside = (path: string | null): void => {
        if (path !== null) ctx.log(`Moved ${path} aside: it was not a plain file.`);
      };
      // A folder entry that is not a folder, or a lock entry that is not a regular file, blocks every read and lock, so it goes first.
      for (const path of await store.repair()) movedAside(path);
      if (folder === "other") return { revoked: false, cleared: true };
      return signedOut.locked(async (clear) => {
        const { tokens, device, loopback } = await store.inspect();
        const revocation = await revocationIn(ctx, store, tokens, device);
        const revoked = revocation === undefined ? false : await revoke(ctx, store, revocation);
        for (const path of await clear()) movedAside(path);
        return {
          revoked,
          cleared: stored(tokens) || (flows && (stored(device) || stored(loopback))) || lockDamaged,
        };
      });
    },
  });
}
