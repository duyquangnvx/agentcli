import { z } from "zod";

import { CliError, type Command, type Context, defineCommand } from "../index.ts";
import { type Account, accountNamed, listedAs, signedInAs } from "./account.ts";
import { ACCOUNT_ERRORS, AUTH_ERRORS, STORE_BUSY } from "./errors.ts";
import { type ProviderCall, providerCall, type TokenSet } from "./grant.ts";
import type { PickedServer, ServerResource } from "./server.ts";
import { STORE_UNREADABLE } from "./store-dir.ts";
import {
  type AccountAt,
  accountAt,
  type ClearingStore,
  openClearingStore,
  openStore,
  readAccounts,
  type StoreAt,
  type StoredSet,
  type StoreFile,
} from "./store.ts";

const LOGOUT_ERRORS = {
  TOKEN_STORE_UNREADABLE: AUTH_ERRORS.TOKEN_STORE_UNREADABLE,
  TOKEN_STORE_BUSY: AUTH_ERRORS.TOKEN_STORE_BUSY,
  ACCOUNT_REQUIRED: ACCOUNT_ERRORS.ACCOUNT_REQUIRED,
  ACCOUNT_AMBIGUOUS: ACCOUNT_ERRORS.ACCOUNT_AMBIGUOUS,
} as const;
type LogoutErrors = typeof LOGOUT_ERRORS;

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
    .describe("The Account to sign out, by the key or label status lists; required"),
});

const stored = (file: StoreFile<unknown>): boolean => file.kind !== "absent";

/** The token to revoke: only from a whole store, since a damaged file beside a valid one means the store cannot be trusted. */
const revocable = <T>(
  tokens: StoreFile<StoredSet<T>>,
  device: StoreFile<unknown>,
): StoredSet<T> | undefined =>
  tokens.kind === "found" && device.kind !== "damaged" ? tokens.value : undefined;

const withoutRefreshToken = <T>({ refreshToken, ...rest }: StoredSet<T>): TokenSet<T> =>
  refreshToken?.in === "file" ? { ...rest, refreshToken: refreshToken.token } : rest;

const accountIn = (input: Readonly<Record<string, unknown>>): string | undefined => {
  const { account } = input;
  return typeof account === "string" ? account : undefined;
};

export function logoutCommand<F, T>({ server, accounts }: LogoutOptions<F, T>): Command {
  type Ctx = Context<LogoutErrors> & { readonly server: PickedServer<F, T> };

  const revocationOf = (
    ctx: Ctx,
    set: TokenSet<T> | undefined,
  ): ((call: ProviderCall) => Promise<void>) | undefined =>
    set === undefined ? undefined : ctx.server.grant.revocation?.(set);

  const failures = (ctx: Ctx, at: StoreAt<F, T> | AccountAt<F, T>) => ({
    unreadable: (): CliError =>
      ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
        hint: `Remove what is not a plain file in ${at.dir} by hand, then run logout again.`,
      }),
    busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
  });

  const accountsUnlessDamaged = async (
    ctx: Ctx,
    at: StoreAt<F, T>,
  ): Promise<readonly Account[] | undefined> => {
    const unreadable = new CliError("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE);
    try {
      return await readAccounts(at, { ...failures(ctx, at), unreadable: () => unreadable });
    } catch (error) {
      if (error === unreadable) return undefined;
      throw error;
    }
  };

  const keyOf = async (
    ctx: Ctx,
    input: Readonly<Record<string, unknown>>,
  ): Promise<string | undefined> => {
    if (!accounts) return undefined;
    const value = accountIn(input);
    const at = ctx.server.store;
    if (value === undefined) {
      const signedIn = await readAccounts(at, failures(ctx, at));
      throw ctx.fail(
        "ACCOUNT_REQUIRED",
        `logout signs out one Account, named with --account; ${signedInAs(signedIn, ctx.server.origin)}.`,
        { hint: "Run it again with --account <key>, a key status lists, or its label." },
      );
    }
    const signedIn = await accountsUnlessDamaged(ctx, at);
    const named = signedIn === undefined ? undefined : accountNamed(signedIn, value);
    if (named?.kind === "found") return named.account.key;
    if (named?.kind === "ambiguous") {
      throw ctx.fail(
        "ACCOUNT_AMBIGUOUS",
        `--account ${value} names several Accounts signed in to ${ctx.server.origin}: ${listedAs(named.candidates)}.`,
        { hint: "Run it again with --account <key>, the key of one of them." },
      );
    }
    return value;
  };

  const storeOf = (ctx: Ctx, key: string | undefined): ClearingStore<F, T> => {
    if (key === undefined) return openStore(ctx.server.store, failures(ctx, ctx.server.store), ctx);
    const at = accountAt(ctx.server.store, key);
    return openClearingStore(at, failures(ctx, at), ctx);
  };
  type Store = ClearingStore<F, T>;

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
        `Could not read the refresh token from ${ctx.server.store.refreshTokens.credentials.name}: ${completed.reason}. Only the access token can be revoked.`,
      );
    }
    return revocationOf(ctx, withoutRefreshToken(set));
  };

  /** Runs the Device Grant's revocation; a failure is logged, since clearing the store signs out either way. */
  const revoke = async (
    ctx: Ctx,
    revocation: (call: ProviderCall) => Promise<void>,
  ): Promise<boolean> => {
    const call = providerCall(
      ctx.fetch,
      (message, options) => new CliError("AUTH_PROVIDER_INVALID", message, options),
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
    input: accounts ? AccountInput : z.object({}),
    output: Logout,
    uses: { server },
    errors: accounts
      ? LOGOUT_ERRORS
      : {
          TOKEN_STORE_UNREADABLE: LOGOUT_ERRORS.TOKEN_STORE_UNREADABLE,
          TOKEN_STORE_BUSY: LOGOUT_ERRORS.TOKEN_STORE_BUSY,
        },
    plan: async (input, ctx): Promise<Plan> => {
      const key = await keyOf(ctx, input);
      const named = key === undefined ? {} : { account: key };
      const store = storeOf(ctx, key);
      const { folder, tokens, device, loopback, lockDamaged } = await store.inspect();
      if (folder !== "folder") return { ...named, revoke: false, clear: folder === "other" };
      return {
        ...named,
        revoke: (await revocationIn(ctx, store, tokens, device)) !== undefined,
        clear: stored(tokens) || stored(device) || stored(loopback) || lockDamaged,
      };
    },
    apply: async ({ account }, ctx): Promise<Logout> => {
      const store = storeOf(ctx, account);
      const { folder, lockDamaged } = await store.inspect();
      if (folder === "absent") return { revoked: false, cleared: false };
      const movedAside = (path: string | null): void => {
        if (path !== null) ctx.log(`Moved ${path} aside: it was not a plain file.`);
      };
      // A folder entry that is not a folder, or a lock entry that is not a regular file, blocks every read and lock, so it goes first.
      for (const path of await store.repair()) movedAside(path);
      if (folder === "other") return { revoked: false, cleared: true };
      return store.locked(async (writer) => {
        const { tokens, device, loopback } = await store.inspect();
        const revocation = await revocationIn(ctx, store, tokens, device);
        const revoked = revocation === undefined ? false : await revoke(ctx, revocation);
        movedAside(await writer.clearTokens());
        movedAside(await writer.clearDevice());
        movedAside(await writer.clearLoopback());
        return {
          revoked,
          cleared: stored(tokens) || stored(device) || stored(loopback) || lockDamaged,
        };
      });
    },
  });
}
