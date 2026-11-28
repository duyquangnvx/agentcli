import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { CliError, Clock } from "../index.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { type Account, AccountSchema, accountFolder, mayBeAccountFolder } from "./account.ts";
import {
  ensureDir,
  errnoOf,
  isEntryAbsent,
  isStoreDir,
  type Regular,
  readRegular,
  removeEntry,
  replaceWith,
  StoreFileBusy,
  type StoreFolder,
  storeFolder,
  strayFolder,
} from "./files.ts";
import { BEARER_TOKEN, type DeviceFlow, EpochMs, type TokenSet } from "./grant.ts";
import { isLockAbsent, lockDamaged, repairLock, withLock } from "./lock.ts";
import { ServerUrl } from "./server.ts";

const TOKENS_FILE = "tokens.json";
const DEVICE_FILE = "device.json";

/**
 * Where a store is: its folder, the `auth` folder above it, the origin it is keyed by, which each file records, and the Device Grant's schemas for its own data.
 * An Account's store also has the Account's `key`, which its Token Set must record.
 */
export interface StoreAt<F, T> {
  readonly dir: string;
  readonly root: string;
  readonly origin: string;
  readonly flowData: z.ZodType<F>;
  readonly tokenData: z.ZodType<T>;
  readonly accountKey?: string | undefined;
}

/** A pending flow as its server's folder keeps it: `signedInAs` is set once a `login` stored the Token Set it gave, for an Account. */
export interface StoredFlow<F> extends DeviceFlow<F> {
  readonly signedInAs?: Account | undefined;
}

/** A Token Set as the store keeps it, with the Account it signs in as when it has one. */
export interface StoredSet<T> extends TokenSet<T> {
  readonly account?: Account | undefined;
}

const tokenFile = <T>(
  origin: string,
  data: z.ZodType<T>,
  account: z.ZodType<Account> | undefined,
): z.ZodType<StoredSet<T>> =>
  z
    .object({
      server: z.literal(origin),
      id: z.string().min(1),
      accessToken: z.string().regex(BEARER_TOKEN),
      expiresAt: EpochMs.optional(),
      issuedAt: EpochMs.optional(),
      refreshToken: z.string().min(1).optional(),
      afterRejection: z.boolean(),
      data,
      account: account ?? z.undefined().optional(),
    })
    .transform((file): StoredSet<T> => ({
      id: file.id,
      accessToken: file.accessToken,
      ...(file.expiresAt === undefined ? {} : { expiresAt: file.expiresAt }),
      ...(file.issuedAt === undefined ? {} : { issuedAt: file.issuedAt }),
      ...(file.refreshToken === undefined ? {} : { refreshToken: file.refreshToken }),
      afterRejection: file.afterRejection,
      data: file.data,
      ...(file.account === undefined ? {} : { account: file.account }),
    }));

const accountOf = (key: string | undefined): z.ZodType<Account> | undefined =>
  key === undefined ? undefined : z.object({ key: z.literal(key), label: z.string() });

const deviceFile = <F>(origin: string, data: z.ZodType<F>): z.ZodType<StoredFlow<F>> =>
  z
    .object({
      server: z.literal(origin),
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
    if (error instanceof StoreFileBusy) throw error;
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

/** The call a store's lock waits within. */
export interface StoreCall {
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

/** What `locked` hands its work: the only way to change the store, refusing once the work settles. A clear returns the path an entry that was not a regular file was moved aside to, if any. */
export interface StoreWriter<F, T> {
  writeTokens(set: StoredSet<T>): Promise<void>;
  clearTokens(): Promise<string | null>;
  writeDevice(flow: StoredFlow<F>): Promise<void>;
  clearDevice(): Promise<string | null>;
}

/** The store as it stands, read without throwing. */
interface StoreInspection<F, T> {
  readonly folder: StoreFolder;
  readonly tokens: StoreFile<StoredSet<T>>;
  readonly device: StoreFile<StoredFlow<F>>;
  readonly lockDamaged: boolean;
}

/** The store read without its lock. */
export interface StoreReader<F, T> {
  /** The stored token set, null when there is none; a damaged one fails as `unreadable`. */
  tokens(): Promise<StoredSet<T> | null>;
  /** The stored device flow, null when there is none; a damaged one fails as `unreadable`. */
  device(): Promise<StoredFlow<F> | null>;
  mayHoldTokens(): Promise<boolean>;
  inspect(): Promise<StoreInspection<F, T>>;
}

export interface TokenStore<F, T> extends StoreReader<F, T> {
  /** Runs `work` holding the lock, waiting for it until `signal` (the call's by default) aborts or the wait ends, which fails as `busy`. */
  locked<R>(work: (writer: StoreWriter<F, T>) => Promise<R>, signal?: AbortSignal): Promise<R>;
  /** Removes an entry in the folder's place that is not a folder, and moves a damaged lock aside so it can be taken; returns the paths moved aside. */
  repair(): Promise<string[]>;
}

const unlessBusy = async <T>(busy: () => CliError, read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (error instanceof StoreFileBusy) throw Object.assign(busy(), { cause: error });
    throw error;
  }
};

export function readStore<F, T>(
  { dir, root, origin, flowData, tokenData, accountKey }: StoreAt<F, T>,
  { unreadable, busy }: StoreFailures,
): StoreReader<F, T> {
  const tokenSet = tokenFile(origin, tokenData, accountOf(accountKey));
  const deviceFlow = deviceFile(origin, flowData);
  const read = <V>(name: string, schema: z.ZodType<V>): Promise<V | null> =>
    unlessBusy(busy, async () => {
      const file = await inspectFile(dir, root, name, schema);
      if (file.kind === "damaged") throw unreadable();
      return file.kind === "found" ? file.value : null;
    });
  return {
    tokens: () => read(TOKENS_FILE, tokenSet),
    device: () => read(DEVICE_FILE, deviceFlow),
    mayHoldTokens: async () =>
      !((await isLockAbsent(dir)) && (await isEntryAbsent(join(dir, TOKENS_FILE)))),
    inspect: () =>
      unlessBusy(busy, async () => {
        const folder = await storeFolder(dir, root);
        return {
          folder,
          tokens: await inspectFile(dir, root, TOKENS_FILE, tokenSet),
          device: await inspectFile(dir, root, DEVICE_FILE, deviceFlow),
          lockDamaged: folder === "folder" && (await lockDamaged(dir)),
        };
      }),
  };
}

/** The store of the Account `key` in the server's folder `at`. */
export const accountAt = <F, T>(at: StoreAt<F, T>, key: string): StoreAt<F, T> => ({
  ...at,
  dir: join(at.dir, accountFolder(key)),
  accountKey: key,
});

/** An Account signed in on a server, with when its stored access token expires. */
export interface StoredAccount extends Account {
  readonly expiresAt?: number | undefined;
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

/** The Accounts signed in on the server whose folder is `at`, by key; a Token Set that is damaged, or recorded for a key whose folder is another, fails as `unreadable`. */
export function readAccounts<F, T>(
  at: StoreAt<F, T>,
  { unreadable, busy }: StoreFailures,
): Promise<StoredAccount[]> {
  const tokenSet = tokenFile(at.origin, at.tokenData, AccountSchema);
  return unlessBusy(busy, async () => {
    const folder = await storeFolder(at.dir, at.root);
    if (folder === "other") throw unreadable();
    if (folder === "absent") return [];
    const accounts: StoredAccount[] = [];
    for (const name of await folderNames(at.dir)) {
      const file = await inspectFile(join(at.dir, name), at.root, TOKENS_FILE, tokenSet);
      if (file.kind === "absent") continue;
      const account = file.kind === "found" ? file.value.account : undefined;
      if (account === undefined || accountFolder(account.key) !== name) throw unreadable();
      const { expiresAt } = file.kind === "found" ? file.value : {};
      accounts.push({ ...account, ...(expiresAt === undefined ? {} : { expiresAt }) });
    }
    return accounts.toSorted(byKey);
  });
}

export function openStore<F, T>(
  at: StoreAt<F, T>,
  { unreadable, busy }: StoreFailures,
  { clock, signal }: StoreCall,
): TokenStore<F, T> {
  const { dir, root, origin, accountKey } = at;
  const writable = (set: StoredSet<T>): StoredSet<T> => {
    if (set.account?.key !== accountKey) {
      throw new Error("A Token Set was written to the store of an Account it does not record.");
    }
    return set;
  };
  const write = async (name: string, value: object): Promise<void> => {
    await ensureDir(dir, unreadable, root);
    await replaceWith(dir, name, JSON.stringify({ server: origin, ...value }));
  };
  const clear = async (name: string): Promise<string | null> =>
    (await isStoreDir(dir, unreadable, root)) ? removeEntry(dir, name, unreadable) : null;
  const writerUntil = (released: () => boolean): StoreWriter<F, T> => {
    const held = <R>(change: () => Promise<R>): Promise<R> =>
      released()
        ? Promise.reject(new Error("A store writer was used after its lock was released."))
        : change();
    return {
      writeTokens: (set) => held(() => write(TOKENS_FILE, writable(set))),
      clearTokens: () => held(() => clear(TOKENS_FILE)),
      writeDevice: (flow) => held(() => write(DEVICE_FILE, flow)),
      clearDevice: () => held(() => clear(DEVICE_FILE)),
    };
  };
  return {
    ...readStore(at, { unreadable, busy }),
    locked: (work, lockSignal = signal) =>
      unlessBusy(busy, () =>
        withLock(dir, { clock, signal: lockSignal, busy, unreadable, root }, async () => {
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
