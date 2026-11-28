import { join } from "node:path";

import { ConfigDirEnv, configDir, defineResource, type Resource } from "../index.ts";
import type { DeviceGrant } from "./grant.ts";
import type { Server } from "./server.ts";
import type { StoreAt } from "./store.ts";

/** The variables `auth`, `login`, `logout` and `status` read besides `tokenEnv` and the CLI's own `env`. */
export interface StoreEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
}

/** The CLI's config folder, read from `ConfigDirEnv` as its own schema parses it, so every command finds the same store whatever the CLI's `env` does with these variables. */
export const configFolder: Resource<
  string,
  StoreEnv,
  Readonly<Record<never, never>>
> = defineResource({
  env: ConfigDirEnv,
  create: (ctx): string => configDir(ctx.cli, ctx.env),
});

export const storeAt = <F, T>(
  folder: string,
  server: Server,
  grant: DeviceGrant<F, T>,
): StoreAt<F, T> => ({
  dir: join(folder, "auth", server.folder),
  root: join(folder, "auth"),
  origin: server.origin,
  flowData: grant.flowData,
  tokenData: grant.tokenData,
});

export const STORE_UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";
