import { join } from "node:path";

import { z } from "zod";

import { type CliError, ConfigDirEnv, configDir, defineResource, type Resource } from "../index.ts";
import { TOKEN_STORE_ENV, TokenStoreKind } from "./credential-store.ts";
import type { Grant } from "./grant.ts";
import { credentialStore } from "./os-credentials.ts";
import type { Server } from "./server.ts";
import type { RefreshTokens, StoreAt, StoreUnavailable } from "./store.ts";

/** The variables `auth`, `login`, `logout` and `status` read besides `tokenEnv` and the CLI's own `env`. */
export interface StoreEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
  readonly AGENTCLI_TOKEN_STORE?: TokenStoreKind | undefined;
}

/** The CLI's config folder, read from `ConfigDirEnv` as its own schema parses it, so every command finds the same store whatever the CLI's `env` does with these variables; found only when asked, so a call that never opens the store needs no home folder. */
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

/** Where refresh tokens go, before a Token Set's own item is named: the CLI's default, unless the Operator picks another with `AGENTCLI_TOKEN_STORE`. */
export interface TokenStoreChoice {
  readonly kind: TokenStoreKind;
  readonly credentials: RefreshTokens["credentials"];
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

const NO_DEVICE_FLOW = z.never();

export const storeAt = <F, T>(
  folder: () => string,
  server: Server,
  grant: Grant<F, T>,
  { kind, credentials, service }: TokenStoreChoice,
): StoreAt<F, T> => ({
  get dir() {
    return join(folder(), "auth", server.folder);
  },
  get root() {
    return join(folder(), "auth");
  },
  server: server.url,
  flowData: grant.kind === "device" ? grant.flowData : NO_DEVICE_FLOW,
  tokenData: grant.tokenData,
  refreshTokens: { kind, credentials, item: { service, account: server.folder } },
});

export const STORE_UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";

export const storeUnavailable = <F, T>(
  fail: (message: string, options: { readonly hint: string; readonly cause?: unknown }) => CliError,
  { refreshTokens }: StoreAt<F, T>,
  problem: StoreUnavailable,
  cause?: unknown,
): CliError => {
  const caused = cause === undefined ? {} : { cause };
  if (problem.in === "folder") {
    return fail(`Could not create the token store folder ${problem.dir}: ${problem.errno}.`, {
      ...caused,
      hint: `Remove or move any file that stands in the path of ${problem.dir} and let this user write there, or set XDG_CONFIG_HOME to the absolute path of a folder this user can write to, then run the call again.`,
    });
  }
  return fail(
    `Could not use ${refreshTokens.credentials.name} for the refresh token: ${problem.reason}.`,
    {
      ...caused,
      hint:
        refreshTokens.kind === "credential-store"
          ? `Set ${TOKEN_STORE_ENV}=file to keep refresh tokens in the config folder instead, then run login again.`
          : "Run login again: it keeps the new refresh token in the config folder, without the credential store.",
    },
  );
};
