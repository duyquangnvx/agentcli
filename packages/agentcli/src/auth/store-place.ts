import { z } from "zod";

import { ConfigDirEnv, configDir, defineResource, type Resource } from "../index.ts";
import { TOKEN_STORE_ENV, TokenStoreKind } from "./credential-store.ts";
import type { Grant } from "./grant.ts";
import { credentialStore } from "./os-credentials.ts";
import type { ServerId } from "./server.ts";
import type { RefreshTokenChoice } from "./store-refresh-token.ts";

/** The variables `auth`, `login`, `logout` and `status` read besides `tokenEnv` and the CLI's own `env`. */
export interface StoreEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
  readonly AGENTCLI_TOKEN_STORE?: TokenStoreKind | undefined;
}

/** The CLI's config folder, read from `ConfigDirEnv` as its own schema parses it, so every command finds the same store whatever the CLI's `env` does with these variables. */
export const configFolder: Resource<
  () => string,
  StoreEnv,
  Readonly<Record<never, never>>
> = defineResource({
  env: ConfigDirEnv,
  create:
    (ctx): (() => string) =>
    () =>
      configDir(ctx.cli, ctx.env),
});

const TokenStoreEnv = z.object({
  [TOKEN_STORE_ENV]: TokenStoreKind.optional().describe(
    "Where refresh tokens are kept: credential-store, the OS credential store, or file, the config folder",
  ),
});

/** Where refresh tokens go: the CLI's default, unless the Operator picks another with `AGENTCLI_TOKEN_STORE`, and `service`, the credential store's name for the CLI's items. */
export interface TokenStoreChoice extends RefreshTokenChoice {
  readonly service: string;
}

export const tokenStoreChoice = (
  byDefault: TokenStoreKind,
): Resource<TokenStoreChoice, StoreEnv, Readonly<Record<never, never>>> =>
  defineResource({
    env: TokenStoreEnv,
    uses: { credentialStore },
    create: (ctx): TokenStoreChoice => ({
      kind: ctx.env[TOKEN_STORE_ENV] ?? byDefault,
      credentials: ctx.credentialStore,
      service: `agentcli:${ctx.cli.name}`,
    }),
  });

/**
 * Where one Server's Token Sets are, which `openStore` opens: under the config folder `configFolder` gives, for the Server `server`, with the Grant's schemas for its own data and where refresh tokens go.
 * With `accounts`, the CLI signs in as several Accounts, each with a Token Set of its own.
 */
export interface StorePlace<F, T> {
  readonly configFolder: () => string;
  readonly server: ServerId;
  readonly flowData: z.ZodType<F>;
  readonly tokenData: z.ZodType<T>;
  readonly refreshTokens: TokenStoreChoice;
  readonly accounts: boolean;
}

const NO_DEVICE_FLOW = z.never();

export const storePlace = <F, T>(
  configFolderOf: () => string,
  server: ServerId,
  grant: Grant<F, T>,
  refreshTokens: TokenStoreChoice,
  accounts: boolean,
): StorePlace<F, T> => ({
  configFolder: configFolderOf,
  server,
  flowData: grant.kind === "device" ? grant.flowData : NO_DEVICE_FLOW,
  tokenData: grant.tokenData,
  refreshTokens,
  accounts,
});
