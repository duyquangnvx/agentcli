import { join } from "node:path";

import { type CliInfo, configDir } from "../index.ts";
import type { Server } from "./server.ts";
import type { StoreAt } from "./store.ts";

/** The variables `auth`, `login`, `logout` and `status` read besides `tokenEnv` and the CLI's own `env`. */
export interface StoreEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
}

export const storeDir = (cli: CliInfo, env: StoreEnv, server: Server): string =>
  join(
    configDir(cli, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }),
    "auth",
    server.folder,
  );

export const storeAt = (cli: CliInfo, env: StoreEnv, server: Server): StoreAt => ({
  dir: storeDir(cli, env, server),
  origin: server.origin,
});

export const STORE_UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";
