import {
  type CredentialItem,
  type CredentialStore,
  CredentialStoreUnavailable,
  type TokenStoreKind,
} from "./credential-store.ts";

/** Where `tokens.json` records a Token Set's refresh token to be: in itself, or in the OS credential store's item. */
export type HeldRefreshToken =
  | { readonly in: "file"; readonly token: string }
  | { readonly in: "credential-store" };

type RefreshTokenRead =
  | { readonly kind: "read"; readonly token: string }
  | { readonly kind: "missing" }
  | { readonly kind: "unreachable"; readonly store: string; readonly reason: string };

/** Where new refresh tokens go, `kind`, unless the Token Set records another, and the OS credential store that may hold them. */
export interface RefreshTokenChoice {
  readonly kind: TokenStoreKind;
  readonly credentials: CredentialStore;
}

/**
 * One Token Set's refresh token, in the home ADR 0028 gives it.
 * `keep` puts a new one where `kind` says, to be done before `tokens.json` is written, and answers what that file records; it throws `CredentialStoreUnavailable` when the credential store cannot take it.
 * `read` and `forget` act where `tokens.json` recorded it, whatever `kind` says now; `forget` logs an item it cannot remove.
 */
export interface RefreshTokenHome {
  keep(token: string): Promise<HeldRefreshToken>;
  read(held: HeldRefreshToken): Promise<RefreshTokenRead>;
  forget(held: HeldRefreshToken): Promise<void>;
}

interface Adapter<H extends HeldRefreshToken> {
  keep(token: string): Promise<H>;
  read(held: H): Promise<RefreshTokenRead>;
  forget(): Promise<void>;
}

const inFile: Adapter<Extract<HeldRefreshToken, { in: "file" }>> = {
  keep: async (token) => ({ in: "file", token }),
  read: async ({ token }) => ({ kind: "read", token }),
  forget: async () => undefined,
};

export const IN_CREDENTIAL_STORE = { in: "credential-store" } as const;

const reasonOrRethrow = (error: unknown): string => {
  if (error instanceof CredentialStoreUnavailable) return error.message;
  throw error;
};

const inCredentialStore = (
  credentials: CredentialStore,
  item: CredentialItem,
  log: (message: string) => void,
): Adapter<typeof IN_CREDENTIAL_STORE> => {
  let itemHolds: string | undefined;
  return {
    keep: async (token) => {
      if (itemHolds !== token) {
        await credentials.write(item, token);
        itemHolds = token;
      }
      return IN_CREDENTIAL_STORE;
    },
    read: async () => {
      let read: string | null;
      try {
        read = await credentials.read(item);
      } catch (error) {
        return { kind: "unreachable", store: credentials.name, reason: reasonOrRethrow(error) };
      }
      if (read === null) return { kind: "missing" };
      itemHolds = read;
      return { kind: "read", token: read };
    },
    forget: async () => {
      itemHolds = undefined;
      try {
        await credentials.remove(item);
      } catch (error) {
        log(
          `The refresh token stays in ${credentials.name}, which could not be reached: ${reasonOrRethrow(error)}. The next login replaces it.`,
        );
      }
    },
  };
};

/** The refresh token of the Token Set whose item in the credential store is `item`; what it knows the item holds lasts as long as it does, so a store makes one per lock it takes. */
export function refreshTokenHome(
  { kind, credentials }: RefreshTokenChoice,
  item: CredentialItem,
  log: (message: string) => void,
): RefreshTokenHome {
  const store = inCredentialStore(credentials, item, log);
  return {
    keep: (token) => (kind === "file" ? inFile.keep(token) : store.keep(token)),
    read: (held) => (held.in === "file" ? inFile.read(held) : store.read(held)),
    forget: (held) => (held.in === "file" ? inFile.forget() : store.forget()),
  };
}
