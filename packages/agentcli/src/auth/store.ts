import { rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { CliError, Clock } from "../index.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import {
  ensureDir,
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
import { isLockAbsent, lockDamaged, repairLock, withLock } from "./lock.ts";
import { ServerUrl } from "./server.ts";

const TOKENS_FILE = "tokens.json";
const DEVICE_FILE = "device.json";
// The range of a JavaScript Date (ECMA-262 §21.4.1.1), so a stored time always converts.
export const MAX_DATE_MS = 8_640_000_000_000_000;

/** The endpoints a Token Set was signed in with, the only ones its tokens are ever sent to. */
export interface TokenEndpoints {
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string | undefined;
}

export interface TokenSet {
  /** Unique to each set stored, so a call can tell whether the stored set is the one it sent a token from. */
  readonly id: string;
  readonly accessToken: string;
  readonly expiresAt?: number | undefined;
  /** When the provider issued it, so a lifetime shorter than the refresh margin can be told apart. */
  readonly issuedAt?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly afterRejection: boolean;
  readonly endpoints: TokenEndpoints;
}

// isolatedDeclarations needs TokenSet spelled out; the annotation keeps the schema in step with it.
// RFC 6750 §2.1 b64token: what an `Authorization: Bearer` header can carry.
export const BEARER_TOKEN: RegExp = /^[A-Za-z0-9\-._~+/]+=*$/;

const EpochMs = z.number().int().min(-MAX_DATE_MS).max(MAX_DATE_MS);

const TokenEndpointsSchema = z.object({
  tokenEndpoint: ServerUrl,
  revocationEndpoint: ServerUrl.optional(),
});

const TokenSetSchema: z.ZodType<TokenSet> = z.object({
  id: z.string().min(1),
  accessToken: z.string().regex(BEARER_TOKEN),
  expiresAt: EpochMs.optional(),
  issuedAt: EpochMs.optional(),
  refreshToken: z.string().min(1).optional(),
  afterRejection: z.boolean(),
  endpoints: TokenEndpointsSchema,
});

/** A device flow in progress (RFC 8628 §3.2): its codes, when it expires and how many seconds apart to poll. */
export interface DeviceFlow {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string | undefined;
  readonly expiresAt: number;
  readonly interval: number;
  readonly endpoints: TokenEndpoints;
}

const DeviceFlowSchema: z.ZodType<DeviceFlow> = z.object({
  deviceCode: z.string().min(1),
  userCode: z.string().min(1),
  verificationUri: ServerUrl,
  verificationUriComplete: ServerUrl.optional(),
  expiresAt: z.number().int().min(-MAX_DATE_MS).max(MAX_DATE_MS),
  interval: z.number().positive(),
  endpoints: TokenEndpointsSchema,
});

/** Where a server's store is: its folder, and the origin it is keyed by, the only one a stored token endpoint may be on. */
export interface StoreAt {
  readonly dir: string;
  readonly origin: string;
}

const onOrigin = <T extends { readonly endpoints: TokenEndpoints }>(
  schema: z.ZodType<T>,
  origin: string,
): z.ZodType<T> =>
  schema.refine(
    ({ endpoints: { tokenEndpoint } }) =>
      URL.canParse(tokenEndpoint) && new URL(tokenEndpoint).origin === origin,
  );

/** What a store file holds: nothing, a valid value, or something damaged or unreadable. */
export type StoreFile<T> =
  | { readonly kind: "absent" }
  | { readonly kind: "found"; readonly value: T }
  | { readonly kind: "damaged" };

const ABSENT = { kind: "absent" } as const;
const DAMAGED = { kind: "damaged" } as const;

const inspectFile = async <T>(
  dir: string,
  name: string,
  schema: z.ZodType<T>,
): Promise<StoreFile<T>> => {
  const folder = await storeFolder(dir);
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
export interface StoreWriter {
  writeTokens(set: TokenSet): Promise<void>;
  clearTokens(): Promise<string | null>;
  writeDevice(flow: DeviceFlow): Promise<void>;
  clearDevice(): Promise<string | null>;
}

/** The store as it stands, read without throwing. */
interface StoreInspection {
  readonly folder: StoreFolder;
  readonly tokens: StoreFile<TokenSet>;
  readonly device: StoreFile<DeviceFlow>;
  readonly lockDamaged: boolean;
}

/** The store read without its lock. */
export interface StoreReader {
  /** The stored token set, null when there is none; a damaged one fails as `unreadable`. */
  tokens(): Promise<TokenSet | null>;
  /** The stored device flow, null when there is none; a damaged one fails as `unreadable`. */
  device(): Promise<DeviceFlow | null>;
  mayHoldTokens(): Promise<boolean>;
  inspect(): Promise<StoreInspection>;
}

export interface TokenStore extends StoreReader {
  /** Runs `work` holding the lock, waiting for it until `signal` (the call's by default) aborts or the wait ends, which fails as `busy`. */
  locked<T>(work: (writer: StoreWriter) => Promise<T>, signal?: AbortSignal): Promise<T>;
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

export function readStore(
  { dir, origin }: StoreAt,
  { unreadable, busy }: StoreFailures,
): StoreReader {
  const tokenSet = onOrigin(TokenSetSchema, origin);
  const deviceFlow = onOrigin(DeviceFlowSchema, origin);
  const read = <T>(name: string, schema: z.ZodType<T>): Promise<T | null> =>
    unlessBusy(busy, async () => {
      const file = await inspectFile(dir, name, schema);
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
        const folder = await storeFolder(dir);
        return {
          folder,
          tokens: await inspectFile(dir, TOKENS_FILE, tokenSet),
          device: await inspectFile(dir, DEVICE_FILE, deviceFlow),
          lockDamaged: folder === "folder" && (await lockDamaged(dir)),
        };
      }),
  };
}

export function openStore(
  at: StoreAt,
  { unreadable, busy }: StoreFailures,
  { clock, signal }: StoreCall,
): TokenStore {
  const { dir } = at;
  const write = async (name: string, value: TokenSet | DeviceFlow): Promise<void> => {
    await ensureDir(dir, unreadable);
    await replaceWith(dir, name, JSON.stringify(value));
  };
  const clear = async (name: string): Promise<string | null> =>
    (await isStoreDir(dir, unreadable)) ? removeEntry(dir, name, unreadable) : null;
  const writerUntil = (released: () => boolean): StoreWriter => {
    const held = <T>(change: () => Promise<T>): Promise<T> =>
      released()
        ? Promise.reject(new Error("A store writer was used after its lock was released."))
        : change();
    return {
      writeTokens: (set) => held(() => write(TOKENS_FILE, set)),
      clearTokens: () => held(() => clear(TOKENS_FILE)),
      writeDevice: (flow) => held(() => write(DEVICE_FILE, flow)),
      clearDevice: () => held(() => clear(DEVICE_FILE)),
    };
  };
  return {
    ...readStore(at, { unreadable, busy }),
    locked: (work, lockSignal = signal) =>
      unlessBusy(busy, () =>
        withLock(dir, { clock, signal: lockSignal, busy, unreadable }, async () => {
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
        const stray = await strayFolder(dir);
        if (stray?.kind === "other") await rm(stray.path, { force: true });
        return stray === null ? repairLock(dir, unreadable) : [];
      }),
  };
}
