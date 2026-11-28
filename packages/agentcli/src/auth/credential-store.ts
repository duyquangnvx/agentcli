import { z } from "zod";

/** One item in the OS credential store: `service` is `agentcli:<cli>`, and `account` names the Token Set's folder below `auth/`. */
export interface CredentialItem {
  readonly service: string;
  readonly account: string;
}

/**
 * The OS credential store, reached through the OS's own tools, by `name` as the Operator calls it, such as `the macOS Keychain`.
 * `read` answers an item's secret, or null when there is no such item; `write` creates the item or replaces its secret; `remove` answers false when there was none. Each throws `CredentialStoreUnavailable` when it cannot reach the store.
 */
export interface CredentialStore {
  readonly name: string;
  read(item: CredentialItem): Promise<string | null>;
  write(item: CredentialItem, secret: string): Promise<void>;
  remove(item: CredentialItem): Promise<boolean>;
}

/** The credential store could not be reached, or refused the secret, for the reason in `message`. */
export class CredentialStoreUnavailable extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CredentialStoreUnavailable";
  }
}

/** Where `oauth()` keeps refresh tokens: the OS credential store, or `tokens.json` in the config folder. */
export type TokenStoreKind = "credential-store" | "file";

export const TokenStoreKind: z.ZodType<TokenStoreKind> = z.enum(["credential-store", "file"]);

export const TOKEN_STORE_ENV = "AGENTCLI_TOKEN_STORE";
