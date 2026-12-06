import type { z } from "zod";

import type { Command, EnvOf, NoEnv } from "../index.ts";
import type { Identify } from "./account.ts";
import { type AuthResource, authResource } from "./auth.ts";
import type { TokenStoreKind } from "./credential-store.ts";
import type { Grant } from "./grant.ts";
import { loginCommand } from "./login.ts";
import { logoutCommand } from "./logout.ts";
import { serverFlag } from "./server-flag.ts";
import { serverPicker, type SigningInEnv, type TokenVariables } from "./server-picked.ts";
import { statusCommand } from "./status.ts";

/**
 * `env` holds the Server Variables, those that pick the server, declared and checked as any command's `env` (`z.object({})` for a CLI with one server).
 * `grantEnv` holds the variables signing in reads that do not pick the server, such as a hostname sent to the provider, declared and checked as `env` is.
 * `grant` gives the Device Grant that signs in to that server, called with the values of `env` and `grantEnv` on each call.
 * `serverName`, given `env`'s values on each call, names the server in words a person reads, such as `prod`, which `--server` matches as well as its origin; it never keys the store.
 * `tokenEnv` names the Token Variable, which holds a token to use instead of the stored one, such as `ACME_TOKEN`, or one per Server as `{ variables, pick }`.
 * `identify`, given the values of `env` and `grantEnv`, for a CLI that signs in as several Accounts of one server, says which Account a token just issued signs in as; without it, a server keeps one Token Set.
 * `tokenStore` is where refresh tokens are kept unless the Operator sets `AGENTCLI_TOKEN_STORE`: `credential-store`, the OS credential store, by default, or `file`, `tokens.json` in the config folder.
 * `scopeHint` writes the hint of `SCOPE_NOT_GRANTED` from the scope-tokens the sign-in lacks, for a CLI whose `login` asks for a scope something else picks, such as a variable.
 */
export interface OAuthOptions<
  E extends z.ZodObject,
  F,
  T,
  G extends z.ZodObject = NoEnv,
  V extends string = string,
> {
  readonly env: E;
  readonly grantEnv?: G | undefined;
  readonly grant: (env: SigningInEnv<E, G>) => Grant<F, T>;
  readonly serverName?: ((env: EnvOf<E>) => string) | undefined;
  readonly tokenEnv: string | TokenVariables<E, V>;
  readonly identify?: Identify<SigningInEnv<E, G>> | undefined;
  readonly tokenStore?: TokenStoreKind | undefined;
  readonly scopeHint?: ((missing: readonly string[]) => string) | undefined;
}

export type { Auth } from "./auth.ts";

export interface OAuth<V = unknown> {
  readonly login: Command;
  readonly logout: Command;
  readonly status: Command;
  readonly auth: AuthResource<V>;
}

export function oauth<
  E extends z.ZodObject,
  F,
  T,
  G extends z.ZodObject = NoEnv,
  V extends string = string,
>(options: OAuthOptions<E, F, T, G, V>): OAuth<SigningInEnv<E, G>> {
  const { serverName, identify, tokenStore = "credential-store", scopeHint } = options;
  const { server, envToken, serverVariables } = serverPicker({ ...options, tokenStore });
  const accounts = identify !== undefined;
  const restated = serverFlag(server, serverVariables, serverName !== undefined);
  const logout = logoutCommand({ server, accounts });
  const login = loginCommand({ server, serverVariables, logout });
  return {
    login,
    logout,
    status: statusCommand({ server, envToken, restated, logout, accounts }),
    auth: authResource({ server, envToken, restated, login, logout, accounts, scopeHint }),
  };
}
