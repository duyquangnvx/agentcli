import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { CliError, Clock } from "../index.ts";
import { FileBusy, replaceWith } from "../internal/atomic-file.ts";
import { errnoOf } from "../internal/guards.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { ListenerFailed, type ListenerFailure } from "../internal/listener-failure.ts";
import { ServerUrl } from "../internal/server-url.ts";
import { type Account, AccountSchema } from "./account.ts";
import { type CredentialItem, CredentialStoreUnavailable } from "./credential-store.ts";
import { BEARER_TOKEN, type DeviceFlow, EpochMs, SCOPE, type TokenSet } from "./grant.ts";
import {
  ensureDir,
  isEntryAbsent,
  isStoreDir,
  type Regular,
  readRegular,
  removeEntry,
  type StoreFolder,
  storeFolder,
  strayFolder,
} from "./store-files.ts";
import { isLockAbsent, lockDamaged, repairLock, withLock } from "./store-lock.ts";
import {
  accountFolder,
  AUTH_FOLDER,
  DEVICE_FILE,
  LOOPBACK_FILE,
  mayBeAccountFolder,
  serverFolder,
  TOKENS_FILE,
} from "./store-names.ts";
import type { StorePlace } from "./store-place.ts";
import {
  type StoreErrors,
  StoreFault,
  type StoreProblem,
  storeError,
  type UnreadableFolder,
  unreadableError,
} from "./store-problem.ts";
import {
  type HeldRefreshToken,
  IN_CREDENTIAL_STORE,
  type RefreshTokenHome,
  refreshTokenHome,
} from "./store-refresh-token.ts";

/** A pending flow as its server's folder keeps it: `signedInAs` is set once a `login` stored the Token Set it gave, for an Account. */
export interface StoredFlow<F> extends DeviceFlow<F> {
  readonly signedInAs?: Account | undefined;
}

/** What the listener of a Loopback Grant's flow recorded: the sign-in it stored, or the failure that ended it, as the error the call reporting it fails with. */
export type LoopbackOutcome =
  | { readonly kind: "signed-in"; readonly account?: Account | undefined }
  | ListenerFailure;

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

const Outcome: z.ZodType<LoopbackOutcome> = z.union([
  z.object({ kind: z.literal("signed-in"), account: AccountSchema.optional() }),
  ListenerFailed,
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

/** A Token Set as `tokens.json` keeps it, with the Account it signs in as when it has one; `refreshToken` says only that it has one, which `complete` reads. */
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
  | {
      readonly kind: "unreachable";
      readonly store: string;
      readonly reason: string;
      readonly error: Error;
    };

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

/** The call a store acts for: the clock and signal its lock waits by, where it logs a credential store item it could not remove, and `errors`, which says how its problems fail the call. */
export interface StoreCall {
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
  readonly errors: StoreErrors;
}

/** The `StoreCall` of a command's or Resource's `ctx`, whose store problems fail as `errors` say. */
export const storeCall = (
  ctx: { readonly clock: Clock; readonly signal: AbortSignal; log(message: string): void },
  errors: StoreErrors,
): StoreCall => ({
  clock: ctx.clock,
  signal: ctx.signal,
  log: (message) => ctx.log(message),
  errors,
});

/** What `locked` hands its work on any store: clearing, each answering the path an entry that was not a regular file was moved aside to, if any. `clearTokens` removes `tokens.json` before the refresh token's item, and logs an item the credential store could not remove. */
export interface ClearingWriter {
  clearTokens(): Promise<string | null>;
  clearDevice(): Promise<string | null>;
  clearLoopback(): Promise<string | null>;
}

/** What `locked` hands its work on an Account's store opened with its label: `writeTokens` keeps a new refresh token in its home before `tokens.json` is written, so a process killed between the two never loses it, and answers the set as stored. */
export interface AccountWriter<T> extends ClearingWriter {
  writeTokens(set: TokenSet<T>): Promise<StoredSet<T>>;
}

/**
 * What `locked` hands its work on a Server's store. `writeTokens` stores the Server's Token Set or, given `account`, which a CLI with Accounts must give and no other may, that Account's,
 * taking the Account's lock while this one is held and waiting for it as this one's wait did, so the locks are always taken in that order. `flows` writes the Server's pending flows.
 */
export interface ServerWriter<F, T> extends ClearingWriter {
  writeTokens(set: TokenSet<T>, account?: Account): Promise<StoredSet<T>>;
  readonly flows: FlowWriter<F>;
}

interface FlowReader<F> {
  device(): Promise<StoredFlow<F> | null>;
  loopback(): Promise<LoopbackFlow | null>;
}

interface FlowWriter<F> {
  writeDevice(flow: StoredFlow<F>): Promise<void>;
  clearDevice(): Promise<string | null>;
  writeLoopback(flow: LoopbackFlow): Promise<void>;
  clearLoopback(): Promise<string | null>;
}

interface StoreInspection<F, T> {
  readonly folder: StoreFolder;
  readonly tokens: StoreFile<StoredSet<T>>;
  readonly device: StoreFile<StoredFlow<F>>;
  readonly loopback: StoreFile<LoopbackFlow>;
  readonly lockDamaged: boolean;
}

export interface SignInExpiry extends Pick<StoredSet<unknown>, "expiresAt"> {
  readonly refreshable: boolean;
}

export const expiryOf = <T>({ expiresAt, refreshToken }: StoredSet<T>): SignInExpiry => ({
  ...(expiresAt === undefined ? {} : { expiresAt }),
  refreshable: refreshToken !== undefined,
});

interface StoredAccount extends Account, SignInExpiry, Pick<StoredSet<unknown>, "scope"> {}

type AccountsRead =
  | { readonly kind: "read"; readonly accounts: readonly StoredAccount[] }
  | { readonly kind: "damaged" };

/**
 * One Token Set store, for a Server or one of its Accounts. Each of its problems fails the call as its `StoreCall`'s `errors` say: a damaged file as `TOKEN_STORE_UNREADABLE`, a lock or file held past the wait as `TOKEN_STORE_BUSY`.
 * - `tokens` reads `tokens.json`, null when there is none; `inspect` reads it and the folder's pending flows without throwing on a damaged one.
 * - `complete` answers a stored set with its refresh token, read from where `tokens.json` recorded it: `missing` when its item in the credential store is gone, `unreachable` with the `error` that is when the store cannot be reached.
 * - `damaged` is the error for data read from it that cannot be trusted, as a Grant's `ProviderCall` reports it.
 * - `locked` runs `work` holding the lock, waiting for it until `signal` (the call's by default) aborts or the wait ends; the writer refuses once `work` settles.
 * - `repair` removes an entry in the folder's place that is not a folder, and moves a damaged lock aside so it can be taken; it answers the paths moved aside.
 */
export interface TokenStore<F, T, W> {
  tokens(): Promise<StoredSet<T> | null>;
  mayHoldTokens(): Promise<boolean>;
  inspect(): Promise<StoreInspection<F, T>>;
  complete(set: StoredSet<T>): Promise<CompletedSet<T>>;
  damaged(): CliError;
  locked<R>(work: (writer: W) => Promise<R>, signal?: AbortSignal): Promise<R>;
  repair(): Promise<string[]>;
}

/** A Server's store, whose `flows` reads its pending flows, `device.json` and `loopback.json`, one of each per Server whether or not it has Accounts, and which on a CLI with Accounts lists them: `accounts` fails as unreadable when a Token Set is damaged, where `listAccounts` answers `damaged`. */
export interface ServerStore<F, T> extends TokenStore<F, T, ServerWriter<F, T>> {
  readonly flows: FlowReader<F>;
  accounts(): Promise<readonly StoredAccount[]>;
  listAccounts(): Promise<AccountsRead>;
}

interface Folder {
  readonly dir: string;
  readonly root: string;
  readonly item: CredentialItem;
  readonly where: UnreadableFolder;
  readonly accountKey?: string | undefined;
}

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

const serverFolderOf = <F, T>(place: StorePlace<F, T>): Folder => {
  const root = join(place.configFolder(), AUTH_FOLDER);
  const folder = serverFolder(place.server);
  const dir = join(root, folder);
  return {
    dir,
    root,
    item: { service: place.refreshTokens.service, account: folder },
    where: place.accounts
      ? { kind: "unreadable", dir, holds: "accounts" }
      : { kind: "unreadable", dir, holds: "token-set" },
  };
};

const accountFolderOf = (server: Folder, key: string): Folder => {
  const dir = join(server.dir, accountFolder(key));
  return {
    dir,
    root: server.root,
    item: { ...server.item, account: `${server.item.account}/${key}` },
    where: { kind: "unreadable", dir, holds: "token-set", account: key },
    accountKey: key,
  };
};

type TokensFile<T> = Omit<StoredSet<T>, "refreshToken"> &
  (
    | { readonly refreshToken?: string; readonly refreshTokenIn?: undefined }
    | { readonly refreshToken?: undefined; readonly refreshTokenIn: "credential-store" }
  );

const tokensFileOf = <T>(
  set: Omit<StoredSet<T>, "refreshToken">,
  held: HeldRefreshToken | undefined,
): TokensFile<T> => {
  if (held === undefined) return set;
  return held.in === "file"
    ? { ...set, refreshToken: held.token }
    : { ...set, refreshTokenIn: held.in };
};

interface FolderWriter<F, T> extends ClearingWriter, FlowWriter<F> {
  writeOwnTokens(set: TokenSet<T>): Promise<StoredSet<T>>;
}

type WriterShape<F, T, W> = (folder: FolderWriter<F, T>, lockSignal: AbortSignal) => W;

const clearing = <F, T>({
  clearTokens,
  clearDevice,
  clearLoopback,
}: FolderWriter<F, T>): ClearingWriter => ({ clearTokens, clearDevice, clearLoopback });

function folderStore<F, T, W>(
  place: StorePlace<F, T>,
  at: Folder,
  account: Account | undefined,
  call: StoreCall,
  shape: WriterShape<F, T, W>,
): {
  readonly store: TokenStore<F, T, W>;
  readonly flows: FlowReader<F>;
  readonly reported: <R>(work: () => Promise<R>) => Promise<R>;
} {
  const { dir, root, accountKey } = at;
  const { server } = place;
  const report = (problem: StoreProblem, cause?: unknown): Error =>
    storeError(problem, call.errors, cause);
  const reported = async <R>(work: () => Promise<R>): Promise<R> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof StoreFault) {
        const { fault } = error;
        throw report(fault.kind === "unreadable" ? at.where : fault, error.cause);
      }
      if (error instanceof FileBusy) throw report({ kind: "busy" }, error);
      if (error instanceof CredentialStoreUnavailable) {
        throw report(
          {
            kind: "credential-store-unavailable",
            store: place.refreshTokens.credentials.name,
            reason: error.message,
            writesTo: place.refreshTokens.kind,
          },
          error,
        );
      }
      throw error;
    }
  };
  const tokenSet = tokenFile(server, place.tokenData, accountOf(accountKey));
  const deviceFlow = deviceFile(server, place.flowData);
  const loopbackFlow = loopbackFile(server);
  const read = <V>(name: string, schema: z.ZodType<V>): Promise<V | null> =>
    reported(async () => {
      const file = await inspectFile(dir, root, name, schema);
      if (file.kind === "damaged") throw new StoreFault({ kind: "unreadable" });
      return file.kind === "found" ? file.value : null;
    });
  const homeOf = (): RefreshTokenHome => refreshTokenHome(place.refreshTokens, at.item, call.log);
  let refreshTokens = homeOf();
  const complete = async (set: StoredSet<T>): Promise<CompletedSet<T>> => {
    const { refreshToken: held, ...rest } = set;
    if (held === undefined) return { kind: "complete", set: rest };
    const token = await refreshTokens.read(held);
    switch (token.kind) {
      case "read":
        return { kind: "complete", set: { ...rest, refreshToken: token.token } };
      case "missing":
        return token;
      case "unreachable":
        return {
          ...token,
          error: report({
            kind: "credential-store-unavailable",
            store: token.store,
            reason: token.reason,
            writesTo: place.refreshTokens.kind,
          }),
        };
    }
  };
  const write = async (
    name: string,
    value: TokensFile<T> | StoredFlow<F> | LoopbackFlow,
  ): Promise<void> => {
    await ensureDir(dir, root);
    await replaceWith(dir, name, JSON.stringify({ server, ...value }));
  };
  const clear = async (name: string): Promise<string | null> =>
    (await isStoreDir(dir, root)) ? removeEntry(dir, name) : null;
  const writeOwnTokens = async (issued: TokenSet<T>): Promise<StoredSet<T>> => {
    const { refreshToken, ...rest } = issued;
    const set = account === undefined ? rest : { ...rest, account };
    const held = refreshToken === undefined ? undefined : await refreshTokens.keep(refreshToken);
    await write(TOKENS_FILE, tokensFileOf(set, held));
    return held === undefined ? set : { ...set, refreshToken: held };
  };
  const clearTokens = async (): Promise<string | null> => {
    const before = await inspectFile(dir, root, TOKENS_FILE, tokenSet);
    const movedAside = await clear(TOKENS_FILE);
    const held = before.kind === "found" ? before.value.refreshToken : undefined;
    if (held !== undefined) await refreshTokens.forget(held);
    return movedAside;
  };
  const writerUntil = (released: () => boolean): FolderWriter<F, T> => {
    const whileHeld = <R>(change: () => Promise<R>): Promise<R> =>
      released()
        ? Promise.reject(new Error("A store writer was used after its lock was released."))
        : reported(change);
    return {
      writeOwnTokens: (set) => whileHeld(() => writeOwnTokens(set)),
      clearTokens: () => whileHeld(clearTokens),
      writeDevice: (flow) => whileHeld(() => write(DEVICE_FILE, flow)),
      clearDevice: () => whileHeld(() => clear(DEVICE_FILE)),
      writeLoopback: (flow) => whileHeld(() => write(LOOPBACK_FILE, flow)),
      clearLoopback: () => whileHeld(() => clear(LOOPBACK_FILE)),
    };
  };
  const store: TokenStore<F, T, W> = {
    tokens: () => read(TOKENS_FILE, tokenSet),
    mayHoldTokens: async () =>
      !((await isLockAbsent(dir)) && (await isEntryAbsent(join(dir, TOKENS_FILE)))),
    inspect: () =>
      reported(async () => {
        const folder = await storeFolder(dir, root);
        return {
          folder,
          tokens: await inspectFile(dir, root, TOKENS_FILE, tokenSet),
          device: await inspectFile(dir, root, DEVICE_FILE, deviceFlow),
          loopback: await inspectFile(dir, root, LOOPBACK_FILE, loopbackFlow),
          lockDamaged: folder === "folder" && (await lockDamaged(dir)),
        };
      }),
    complete,
    damaged: () => unreadableError(at.where, call.errors),
    locked: (work, lockSignal = call.signal) =>
      reported(() =>
        withLock(dir, { clock: call.clock, signal: lockSignal, root }, async () => {
          refreshTokens = homeOf();
          let released = false;
          try {
            return await work(
              shape(
                writerUntil(() => released),
                lockSignal,
              ),
            );
          } finally {
            released = true;
          }
        }),
      ),
    repair: () =>
      reported(async () => {
        const stray = await strayFolder(dir, root);
        if (stray?.kind === "other") await rm(stray.path, { force: true });
        return stray === null ? repairLock(dir) : [];
      }),
  };
  const flows: FlowReader<F> = {
    device: () => read(DEVICE_FILE, deviceFlow),
    loopback: () => read(LOOPBACK_FILE, loopbackFlow),
  };
  return { store, flows, reported };
}

const accountWriter = <F, T>(folder: FolderWriter<F, T>): AccountWriter<T> => ({
  ...clearing(folder),
  writeTokens: folder.writeOwnTokens,
});

const accountStore = <F, T>(place: StorePlace<F, T>, call: StoreCall, account: Account) =>
  folderStore(
    place,
    accountFolderOf(serverFolderOf(place), account.key),
    account,
    call,
    accountWriter,
  ).store;

const ACCOUNT_MISMATCH =
  "A Token Set is stored for an Account through its Server's store exactly when the CLI signs in as several Accounts.";

function serverStore<F, T>(place: StorePlace<F, T>, call: StoreCall): ServerStore<F, T> {
  const at = serverFolderOf(place);
  const serverWriter = (
    folder: FolderWriter<F, T>,
    lockSignal: AbortSignal,
  ): ServerWriter<F, T> => ({
    ...clearing(folder),
    flows: {
      writeDevice: folder.writeDevice,
      clearDevice: folder.clearDevice,
      writeLoopback: folder.writeLoopback,
      clearLoopback: folder.clearLoopback,
    },
    writeTokens: (set, account) => {
      if ((account !== undefined) !== place.accounts) {
        return Promise.reject(new Error(ACCOUNT_MISMATCH));
      }
      if (account === undefined) return folder.writeOwnTokens(set);
      return accountStore(place, call, account).locked(
        (writer) => writer.writeTokens(set),
        lockSignal,
      );
    },
  });
  const { store, flows, reported } = folderStore(place, at, undefined, call, serverWriter);
  const tokenSet = tokenFile(place.server, place.tokenData, AccountSchema);
  const listAccounts = (): Promise<AccountsRead> => reported(listed);
  const listed = async (): Promise<AccountsRead> => {
    const folder = await storeFolder(at.dir, at.root);
    if (folder === "other") return { kind: "damaged" };
    if (folder === "absent") return { kind: "read", accounts: [] };
    const accounts: StoredAccount[] = [];
    for (const name of await folderNames(at.dir)) {
      const file = await inspectFile(join(at.dir, name), at.root, TOKENS_FILE, tokenSet);
      if (file.kind === "absent") continue;
      const found = file.kind === "found" ? file.value : undefined;
      const signedIn = found?.account;
      if (found === undefined || signedIn === undefined || accountFolder(signedIn.key) !== name) {
        return { kind: "damaged" };
      }
      accounts.push({
        ...signedIn,
        ...expiryOf(found),
        ...(found.scope === undefined ? {} : { scope: found.scope }),
      });
    }
    return { kind: "read", accounts: accounts.toSorted(byKey) };
  };
  return {
    ...store,
    flows,
    listAccounts,
    accounts: async () => {
      const read = await listAccounts();
      if (read.kind === "damaged") throw store.damaged();
      return read.accounts;
    },
  };
}

/**
 * Opens the Token Set store of the Server at `place`, or, given `account`, of that Account on it: the only module that knows where in the config folder a Token Set and its refresh token live, and which locks a write takes.
 * An Account given by its key alone, as `logout` names one whose label it may not read, gives a store whose writer only clears; with no Account, the Server's store writes its own Token Set, as a CLI without Accounts keeps it.
 */
export function openStore<F, T>(place: StorePlace<F, T>, call: StoreCall): ServerStore<F, T>;
export function openStore<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
  account: Account | undefined,
): TokenStore<F, T, AccountWriter<T>>;
export function openStore<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
  account: string,
): TokenStore<F, T, ClearingWriter>;
export function openStore<F, T>(
  place: StorePlace<F, T>,
  call: StoreCall,
  account?: Account | string,
): ServerStore<F, T> | TokenStore<F, T, AccountWriter<T>> | TokenStore<F, T, ClearingWriter> {
  if (account === undefined) return serverStore(place, call);
  if (typeof account !== "string") return accountStore(place, call, account);
  const at = accountFolderOf(serverFolderOf(place), account);
  return folderStore(place, at, undefined, call, clearing).store;
}
