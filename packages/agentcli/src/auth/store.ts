import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { CliError, Clock } from "../index.ts";
import { FileBusy, replaceWith } from "../internal/atomic-file.ts";
import { errnoOf } from "../internal/guards.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { ServerUrl } from "../internal/server-url.ts";
import { type Account, AccountSchema, accountFolder, mayBeAccountFolder } from "./account.ts";
import {
  type CredentialItem,
  type CredentialStore,
  CredentialStoreUnavailable,
  type TokenStoreKind,
} from "./credential-store.ts";
import {
  type DirFailures,
  ensureDir,
  isEntryAbsent,
  isStoreDir,
  type Regular,
  readRegular,
  removeEntry,
  type StoreFolder,
  storeFolder,
  strayFolder,
} from "./files.ts";
import { BEARER_TOKEN, type DeviceFlow, EpochMs, SCOPE, type TokenSet } from "./grant.ts";
import { isLockAbsent, lockDamaged, repairLock, withLock } from "./lock.ts";
import type { ServerId } from "./server.ts";

const TOKENS_FILE = "tokens.json";
const DEVICE_FILE = "device.json";
const LOOPBACK_FILE = "loopback.json";

/** Where refresh tokens go: `kind` is where a new one is written, and `item` is the Token Set's item in the credential store, where one recorded there is read from. */
export interface RefreshTokens {
  readonly kind: TokenStoreKind;
  readonly credentials: CredentialStore;
  readonly item: CredentialItem;
}

/** Where a server's store is: its folder, the `auth` folder above it, the URL of the server it is keyed by, which each file records, the Device Grant's schemas for its own data, and where its refresh token goes. */
export interface StoreAt<F, T> {
  readonly dir: string;
  readonly root: string;
  readonly server: ServerId;
  readonly flowData: z.ZodType<F>;
  readonly tokenData: z.ZodType<T>;
  readonly refreshTokens: RefreshTokens;
  readonly accountKey?: undefined;
}

/** Where the store of the Account `accountKey` is, in its server's folder; its Token Set must record that key. */
export type AccountAt<F, T> = Omit<StoreAt<F, T>, "accountKey"> & { readonly accountKey: string };

/** A pending flow as its server's folder keeps it: `signedInAs` is set once a `login` stored the Token Set it gave, for an Account. */
export interface StoredFlow<F> extends DeviceFlow<F> {
  readonly signedInAs?: Account | undefined;
}

/** What the listener of a Loopback Grant's flow recorded: the sign-in it stored, or the failure that ended it, as the error the call reporting it fails with. */
export type LoopbackOutcome =
  | { readonly kind: "signed-in"; readonly account?: Account | undefined }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly message: string;
      readonly hint?: string | undefined;
      readonly details?: Readonly<Record<string, string | number | boolean>> | undefined;
    };

/**
 * A Loopback Grant's pending flow as its server's folder keeps it: `id` is unique to each flow started, and `expiresAt` and `heartbeatAt`, when its listener last showed it runs, are in epoch milliseconds.
 * `authorizationUrl` is set once the listener reported it, and `outcome` once the listener finished.
 */
export interface LoopbackFlow {
  readonly id: string;
  readonly expiresAt: number;
  readonly heartbeatAt: number;
  readonly authorizationUrl?: string | undefined;
  readonly outcome?: LoopbackOutcome | undefined;
}

export interface ListeningFlow extends LoopbackFlow {
  readonly authorizationUrl: string;
}

const Outcome: z.ZodType<LoopbackOutcome> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("signed-in"), account: AccountSchema.optional() }),
  z.object({
    kind: z.literal("failed"),
    code: z.string().min(1),
    message: z.string(),
    hint: z.string().optional(),
    details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  }),
]);

const loopbackFile = (server: string): z.ZodType<LoopbackFlow> =>
  z
    .object({
      server: z.literal(server),
      id: z.string().min(1),
      expiresAt: EpochMs,
      heartbeatAt: EpochMs,
      authorizationUrl: ServerUrl.optional(),
      outcome: Outcome.optional(),
    })
    .transform((file): LoopbackFlow => ({
      id: file.id,
      expiresAt: file.expiresAt,
      heartbeatAt: file.heartbeatAt,
      ...(file.authorizationUrl === undefined ? {} : { authorizationUrl: file.authorizationUrl }),
      ...(file.outcome === undefined ? {} : { outcome: file.outcome }),
    }));

type HeldRefreshToken =
  | { readonly in: "file"; readonly token: string }
  | { readonly in: "credential-store" };

/** A Token Set as `tokens.json` keeps it, with the Account it signs in as when it has one, and where its refresh token is. */
export interface StoredSet<T> extends Omit<TokenSet<T>, "refreshToken"> {
  readonly account?: Account | undefined;
  readonly refreshToken?: HeldRefreshToken | undefined;
}

interface IssuedSet<T> extends TokenSet<T> {
  readonly account?: Account | undefined;
}

type CompletedSet<T> =
  | { readonly kind: "complete"; readonly set: IssuedSet<T> }
  | { readonly kind: "missing" }
  | { readonly kind: "unreachable"; readonly reason: string };

const IN_CREDENTIAL_STORE = { in: "credential-store" } as const;

const tokenFile = <T>(
  server: string,
  data: z.ZodType<T>,
  account: z.ZodType<Account> | undefined,
): z.ZodType<StoredSet<T>> =>
  z
    .object({
      server: z.literal(server),
      id: z.string().min(1),
      accessToken: z.string().regex(BEARER_TOKEN),
      expiresAt: EpochMs.optional(),
      issuedAt: EpochMs.optional(),
      refreshToken: z.string().min(1).optional(),
      refreshTokenIn: z.literal("credential-store").optional(),
      scope: z.string().regex(SCOPE).optional(),
      afterRejection: z.boolean(),
      data,
      account: account ?? z.undefined().optional(),
    })
    .refine((file) => file.refreshToken === undefined || file.refreshTokenIn === undefined)
    .transform((file): StoredSet<T> => ({
      id: file.id,
      accessToken: file.accessToken,
      ...(file.expiresAt === undefined ? {} : { expiresAt: file.expiresAt }),
      ...(file.issuedAt === undefined ? {} : { issuedAt: file.issuedAt }),
      ...(file.refreshToken === undefined
        ? {}
        : { refreshToken: { in: "file", token: file.refreshToken } }),
      ...(file.refreshTokenIn === undefined ? {} : { refreshToken: IN_CREDENTIAL_STORE }),
      ...(file.scope === undefined ? {} : { scope: file.scope }),
      afterRejection: file.afterRejection,
      data: file.data,
      ...(file.account === undefined ? {} : { account: file.account }),
    }));

const accountOf = (key: string | undefined): z.ZodType<Account> | undefined =>
  key === undefined ? undefined : z.object({ key: z.literal(key), label: z.string() });

const deviceFile = <F>(server: string, data: z.ZodType<F>): z.ZodType<StoredFlow<F>> =>
  z
    .object({
      server: z.literal(server),
      id: z.string().min(1),
      userCode: z.string().min(1),
      verificationUri: ServerUrl,
      verificationUriComplete: ServerUrl.optional(),
      expiresAt: EpochMs,
      interval: z.number().positive(),
      data,
      signedInAs: AccountSchema.optional(),
    })
    .transform((file): StoredFlow<F> => ({
      id: file.id,
      userCode: file.userCode,
      verificationUri: file.verificationUri,
      ...(file.verificationUriComplete === undefined
        ? {}
        : { verificationUriComplete: file.verificationUriComplete }),
      expiresAt: file.expiresAt,
      interval: file.interval,
      data: file.data,
      ...(file.signedInAs === undefined ? {} : { signedInAs: file.signedInAs }),
    }));

/** What a store file holds: nothing, a valid value, or something damaged or unreadable. */
export type StoreFile<T> =
  | { readonly kind: "absent" }
  | { readonly kind: "found"; readonly value: T }
  | { readonly kind: "damaged" };

const ABSENT = { kind: "absent" } as const;
const DAMAGED = { kind: "damaged" } as const;

const inspectFile = async <T>(
  dir: string,
  root: string,
  name: string,
  schema: z.ZodType<T>,
): Promise<StoreFile<T>> => {
  const folder = await storeFolder(dir, root);
  if (folder !== "folder") return folder === "absent" ? ABSENT : DAMAGED;
  let read: Regular;
  try {
    read = await readRegular(join(dir, name));
  } catch (error) {
    if (error instanceof FileBusy) throw error;
    return DAMAGED;
  }
  if (read.kind !== "file") return read.kind === "absent" ? ABSENT : DAMAGED;
  const parsed = schema.safeParse(jsonOrUndefined(read.text));
  return parsed.success ? { kind: "found", value: parsed.data } : DAMAGED;
};

/** The failures a store raises, made by its caller so each names its own way out. */
export interface StoreFailures {
  readonly unreadable: () => CliError;
  readonly busy: () => CliError;
}

export type StoreUnavailable =
  | { readonly in: "credential-store"; readonly reason: string }
  | { readonly in: "folder"; readonly dir: string; readonly errno: string };

export interface WriterFailures extends StoreFailures {
  readonly unavailable?: ((problem: StoreUnavailable, cause: unknown) => CliError) | undefined;
}

/** The call a store's lock waits within, and where it logs a credential store item it could not remove. */
export interface StoreCall {
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
}

/**
 * What `locked` hands its work: the only way to change the store, refusing once the work settles. A clear returns the path an entry that was not a regular file was moved aside to, if any.
 * `writeTokens` writes a new refresh token to the credential store before `tokens.json`, so a process killed between the two never loses it, and answers the set as stored; `clearTokens` removes `tokens.json` before the item, and logs an item the credential store could not remove.
 */
export interface StoreWriter<F, T> {
  writeTokens(set: TokenSet<T>): Promise<StoredSet<T>>;
  clearTokens(): Promise<string | null>;
  writeDevice(flow: StoredFlow<F>): Promise<void>;
  clearDevice(): Promise<string | null>;
  writeLoopback(flow: LoopbackFlow): Promise<void>;
  clearLoopback(): Promise<string | null>;
}

/** The store as it stands, read without throwing. */
interface StoreInspection<F, T> {
  readonly folder: StoreFolder;
  readonly tokens: StoreFile<StoredSet<T>>;
  readonly device: StoreFile<StoredFlow<F>>;
  readonly loopback: StoreFile<LoopbackFlow>;
  readonly lockDamaged: boolean;
}

/** The store read without its lock. */
export interface StoreReader<F, T> {
  /** The stored token set, null when there is none; a damaged one fails as `unreadable`. */
  tokens(): Promise<StoredSet<T> | null>;
  /** The stored device flow, null when there is none; a damaged one fails as `unreadable`. */
  device(): Promise<StoredFlow<F> | null>;
  loopback(): Promise<LoopbackFlow | null>;
  mayHoldTokens(): Promise<boolean>;
  inspect(): Promise<StoreInspection<F, T>>;
}

/** The store, with `complete`, which answers a stored set with its refresh token, read from the credential store when it is kept there. */
export interface TokenStore<F, T> extends StoreReader<F, T> {
  complete(set: StoredSet<T>): Promise<CompletedSet<T>>;
  /** Runs `work` holding the lock, waiting for it until `signal` (the call's by default) aborts or the wait ends, which fails as `busy`. */
  locked<R>(work: (writer: StoreWriter<F, T>) => Promise<R>, signal?: AbortSignal): Promise<R>;
  /** Removes an entry in the folder's place that is not a folder, and moves a damaged lock aside so it can be taken; returns the paths moved aside. */
  repair(): Promise<string[]>;
}

const unlessBusy = async <T>(busy: () => CliError, read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (error instanceof FileBusy) throw Object.assign(busy(), { cause: error });
    throw error;
  }
};

export function readStore<F, T>(
  { dir, root, server, flowData, tokenData, accountKey }: StoreAt<F, T> | AccountAt<F, T>,
  { unreadable, busy }: StoreFailures,
): StoreReader<F, T> {
  const tokenSet = tokenFile(server, tokenData, accountOf(accountKey));
  const deviceFlow = deviceFile(server, flowData);
  const loopbackFlow = loopbackFile(server);
  const read = <V>(name: string, schema: z.ZodType<V>): Promise<V | null> =>
    unlessBusy(busy, async () => {
      const file = await inspectFile(dir, root, name, schema);
      if (file.kind === "damaged") throw unreadable();
      return file.kind === "found" ? file.value : null;
    });
  return {
    tokens: () => read(TOKENS_FILE, tokenSet),
    device: () => read(DEVICE_FILE, deviceFlow),
    loopback: () => read(LOOPBACK_FILE, loopbackFlow),
    mayHoldTokens: async () =>
      !((await isLockAbsent(dir)) && (await isEntryAbsent(join(dir, TOKENS_FILE)))),
    inspect: () =>
      unlessBusy(busy, async () => {
        const folder = await storeFolder(dir, root);
        return {
          folder,
          tokens: await inspectFile(dir, root, TOKENS_FILE, tokenSet),
          device: await inspectFile(dir, root, DEVICE_FILE, deviceFlow),
          loopback: await inspectFile(dir, root, LOOPBACK_FILE, loopbackFlow),
          lockDamaged: folder === "folder" && (await lockDamaged(dir)),
        };
      }),
  };
}

/** The store of the Account `key` in the server's folder `at`, whose credential store item is named `<server folder>/<key>`. */
export const accountAt = <F, T>(at: StoreAt<F, T>, key: string): AccountAt<F, T> => ({
  ...at,
  dir: join(at.dir, accountFolder(key)),
  refreshTokens: {
    ...at.refreshTokens,
    item: { ...at.refreshTokens.item, account: `${at.refreshTokens.item.account}/${key}` },
  },
  accountKey: key,
});

export interface SignInExpiry extends Pick<StoredSet<unknown>, "expiresAt"> {
  readonly refreshable: boolean;
}

export const expiryOf = <T>({ expiresAt, refreshToken }: StoredSet<T>): SignInExpiry => ({
  ...(expiresAt === undefined ? {} : { expiresAt }),
  refreshable: refreshToken !== undefined,
});

export interface StoredAccount extends Account, SignInExpiry, Pick<StoredSet<unknown>, "scope"> {}

const byKey = (a: Account, b: Account): number => {
  if (a.key === b.key) return 0;
  return a.key < b.key ? -1 : 1;
};

const folderNames = async (dir: string): Promise<string[]> => {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.flatMap((entry) =>
      entry.isDirectory() && mayBeAccountFolder(entry.name) ? [entry.name] : [],
    );
  } catch (error) {
    if (errnoOf(error) === "ENOENT" || errnoOf(error) === "ENOTDIR") return [];
    throw error;
  }
};

export type AccountsRead =
  | { readonly kind: "read"; readonly accounts: readonly StoredAccount[] }
  | { readonly kind: "damaged" };

/** The Accounts signed in on the server whose folder is `at`, by key, or `damaged` when a Token Set is damaged or recorded for a key whose folder is another. */
export function listAccounts<F, T>(at: StoreAt<F, T>, busy: () => CliError): Promise<AccountsRead> {
  const tokenSet = tokenFile(at.server, at.tokenData, AccountSchema);
  return unlessBusy(busy, async (): Promise<AccountsRead> => {
    const folder = await storeFolder(at.dir, at.root);
    if (folder === "other") return { kind: "damaged" };
    if (folder === "absent") return { kind: "read", accounts: [] };
    const accounts: StoredAccount[] = [];
    for (const name of await folderNames(at.dir)) {
      const file = await inspectFile(join(at.dir, name), at.root, TOKENS_FILE, tokenSet);
      if (file.kind === "absent") continue;
      const found = file.kind === "found" ? file.value : undefined;
      const account = found?.account;
      if (found === undefined || account === undefined || accountFolder(account.key) !== name) {
        return { kind: "damaged" };
      }
      accounts.push({
        ...account,
        ...expiryOf(found),
        ...(found.scope === undefined ? {} : { scope: found.scope }),
      });
    }
    return { kind: "read", accounts: accounts.toSorted(byKey) };
  });
}

/** The Accounts signed in on the server whose folder is `at`, by key; a damaged store fails as `unreadable`. */
export async function readAccounts<F, T>(
  at: StoreAt<F, T>,
  { unreadable, busy }: StoreFailures,
): Promise<readonly StoredAccount[]> {
  const read = await listAccounts(at, busy);
  if (read.kind === "damaged") throw unreadable();
  return read.accounts;
}

const reasonOrRethrow = (error: unknown): string => {
  if (error instanceof CredentialStoreUnavailable) return error.message;
  throw error;
};

type TokensFile<T> = Omit<IssuedSet<T>, "refreshToken"> &
  (
    | { readonly refreshToken?: string; readonly refreshTokenIn?: undefined }
    | { readonly refreshToken?: undefined; readonly refreshTokenIn: "credential-store" }
  );

const tokensFileOf = <T>({ refreshToken, ...rest }: IssuedSet<T>, kept: boolean): TokensFile<T> => {
  if (refreshToken === undefined) return rest;
  return kept ? { ...rest, refreshTokenIn: "credential-store" } : { ...rest, refreshToken };
};

const storedOf = <T>({ refreshToken, ...rest }: IssuedSet<T>, kept: boolean): StoredSet<T> => {
  if (refreshToken === undefined) return rest;
  return {
    ...rest,
    refreshToken: kept ? IN_CREDENTIAL_STORE : { in: "file", token: refreshToken },
  };
};

type ClearingWriter<F, T> = Omit<StoreWriter<F, T>, "writeTokens">;

export interface ClearingStore<F, T> extends Omit<TokenStore<F, T>, "locked"> {
  locked<R>(work: (writer: ClearingWriter<F, T>) => Promise<R>, signal?: AbortSignal): Promise<R>;
}

function storeAt<F, T>(
  at: StoreAt<F, T> | AccountAt<F, T>,
  account: Account | undefined,
  { unreadable, busy, unavailable }: WriterFailures,
  { clock, signal, log }: StoreCall,
): TokenStore<F, T> {
  const { dir, root, server, accountKey, refreshTokens } = at;
  const { credentials, item } = refreshTokens;
  const dirFailures: DirFailures = {
    unreadable,
    unavailable:
      unavailable && ((errno, cause) => unavailable({ in: "folder", dir, errno }, cause)),
  };
  const tokenSet = tokenFile(server, at.tokenData, accountOf(accountKey));
  let itemHoldsUnderThisLock: string | undefined;
  const keep = async (refreshToken: string): Promise<void> => {
    if (itemHoldsUnderThisLock === refreshToken) return;
    try {
      await credentials.write(item, refreshToken);
    } catch (error) {
      if (unavailable === undefined) throw error;
      throw unavailable({ in: "credential-store", reason: reasonOrRethrow(error) }, error);
    }
    itemHoldsUnderThisLock = refreshToken;
  };
  const complete = async (set: StoredSet<T>): Promise<CompletedSet<T>> => {
    const { refreshToken, ...rest } = set;
    if (refreshToken === undefined) return { kind: "complete", set: rest };
    if (refreshToken.in === "file") {
      return { kind: "complete", set: { ...rest, refreshToken: refreshToken.token } };
    }
    let read: string | null;
    try {
      read = await credentials.read(item);
    } catch (error) {
      return { kind: "unreachable", reason: reasonOrRethrow(error) };
    }
    if (read === null) return { kind: "missing" };
    itemHoldsUnderThisLock = read;
    return { kind: "complete", set: { ...rest, refreshToken: read } };
  };
  const write = async (
    name: string,
    value: TokensFile<T> | StoredFlow<F> | LoopbackFlow,
  ): Promise<void> => {
    await ensureDir(dir, dirFailures, root);
    await replaceWith(dir, name, JSON.stringify({ server, ...value }));
  };
  const clear = async (name: string): Promise<string | null> =>
    (await isStoreDir(dir, unreadable, root)) ? removeEntry(dir, name, unreadable) : null;
  const writeTokens = async (issued: TokenSet<T>): Promise<StoredSet<T>> => {
    const set: IssuedSet<T> = account === undefined ? issued : { ...issued, account };
    const { refreshToken } = set;
    const kept = refreshTokens.kind === "credential-store" && refreshToken !== undefined;
    if (kept) await keep(refreshToken);
    await write(TOKENS_FILE, tokensFileOf(set, kept));
    return storedOf(set, kept);
  };
  const clearTokens = async (): Promise<string | null> => {
    const before = await inspectFile(dir, root, TOKENS_FILE, tokenSet);
    const movedAside = await clear(TOKENS_FILE);
    if (before.kind !== "found" || before.value.refreshToken?.in !== "credential-store") {
      return movedAside;
    }
    itemHoldsUnderThisLock = undefined;
    try {
      await credentials.remove(item);
    } catch (error) {
      log(
        `The refresh token stays in ${credentials.name}, which could not be reached: ${reasonOrRethrow(error)}. The next login replaces it.`,
      );
    }
    return movedAside;
  };
  const writerUntil = (released: () => boolean): StoreWriter<F, T> => {
    const held = <R>(change: () => Promise<R>): Promise<R> =>
      released()
        ? Promise.reject(new Error("A store writer was used after its lock was released."))
        : change();
    return {
      writeTokens: (set) => held(() => writeTokens(set)),
      clearTokens: () => held(clearTokens),
      writeDevice: (flow) => held(() => write(DEVICE_FILE, flow)),
      clearDevice: () => held(() => clear(DEVICE_FILE)),
      writeLoopback: (flow) => held(() => write(LOOPBACK_FILE, flow)),
      clearLoopback: () => held(() => clear(LOOPBACK_FILE)),
    };
  };
  return {
    ...readStore(at, { unreadable, busy }),
    complete,
    locked: (work, lockSignal = signal) =>
      unlessBusy(busy, () =>
        withLock(dir, { clock, signal: lockSignal, busy, ...dirFailures, root }, async () => {
          itemHoldsUnderThisLock = undefined;
          let released = false;
          try {
            return await work(writerUntil(() => released));
          } finally {
            released = true;
          }
        }),
      ),
    repair: () =>
      unlessBusy(busy, async () => {
        const stray = await strayFolder(dir, root);
        if (stray?.kind === "other") await rm(stray.path, { force: true });
        return stray === null ? repairLock(dir, unreadable) : [];
      }),
  };
}

export const openStore = <F, T>(
  at: StoreAt<F, T>,
  failures: WriterFailures,
  call: StoreCall,
): TokenStore<F, T> => storeAt(at, undefined, failures, call);

export const openAccountStore = <F, T>(
  at: StoreAt<F, T>,
  account: Account,
  failures: WriterFailures,
  call: StoreCall,
): TokenStore<F, T> => storeAt(accountAt(at, account.key), account, failures, call);

export const openClearingStore = <F, T>(
  at: AccountAt<F, T>,
  failures: StoreFailures,
  call: StoreCall,
): ClearingStore<F, T> => storeAt(at, undefined, failures, call);
