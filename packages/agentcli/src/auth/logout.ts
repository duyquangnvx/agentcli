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
  accountNamed,
  accountsDetails,
  ambiguous,
  NAME_AN_ACCOUNT,
  signedInAs,
} from "./account.ts";
import { ACCOUNT_ERRORS, AUTH_ERRORS, STORE_BUSY } from "./errors.ts";
import { type ProviderCall, providerCall, type TokenSet } from "./grant.ts";
import type { PickedServer, ServerResource } from "./server-picked.ts";
import { STORE_UNREADABLE } from "./store-dir.ts";
import {
  type AccountAt,
  accountAt,
  type ClearingStore,
  listAccounts,
  openClearingStore,
  openStore,
  readAccounts,
  type StoreAt,
  type StoredSet,
  type StoreFile,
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

const withoutRefreshToken = <T>({ refreshToken, ...rest }: StoredSet<T>): TokenSet<T> =>
  refreshToken?.in === "file" ? { ...rest, refreshToken: refreshToken.token } : rest;

const failures = <F, T>(
  ctx: Pick<ResourceContext<StoreErrors>, "fail">,
  at: StoreAt<F, T> | AccountAt<F, T>,
) => ({
  unreadable: (): CliError =>
    ctx.fail("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE, {
      hint: `Remove what is not a plain file in ${at.dir} by hand, then run logout again.`,
    }),
  busy: () => ctx.fail("TOKEN_STORE_BUSY", STORE_BUSY),
});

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
      const value = ctx.input.account;
      const at = ctx.server.store;
      if (value === undefined) {
        const signedIn = await readAccounts(at, failures(ctx, at));
        throw ctx.fail(
          "ACCOUNT_REQUIRED",
          `logout signs out one Account, named with --account; ${signedInAs(signedIn, ctx.server.url)}.`,
          { hint: NAME_AN_ACCOUNT, details: accountsDetails(signedIn) },
        );
      }
      const read = await listAccounts(at, failures(ctx, at).busy);
      if (read.kind === "damaged") return value;
      const named = accountNamed(read.accounts, value);
      switch (named.kind) {
        case "found":
          return named.account.key;
        case "ambiguous": {
          const { message, ...options } = ambiguous(value, ctx.server.url, named.candidates);
          throw ctx.fail("ACCOUNT_AMBIGUOUS", message, options);
        }
        case "none":
          return value;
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

  const storeOf = (ctx: Ctx, key: string | undefined): ClearingStore<F, T> => {
    if (key === undefined) {
      return openStore(ctx.server.store, failures(ctx, ctx.server.store), ctx);
    }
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
      () => new CliError("TOKEN_STORE_UNREADABLE", STORE_UNREADABLE),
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
