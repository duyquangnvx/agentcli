import { join } from "node:path";
import { type CliInfo, configDir } from "@duyquangnvx/agentcli";
import { z } from "zod";

/** The variables `auth`, `login`, `logout` and `status` read besides `tokenEnv`. */
export interface StoreEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
}

export const StoreEnvSchema: z.ZodObject<{
  HOME: z.ZodOptional<z.ZodString>;
  XDG_CONFIG_HOME: z.ZodOptional<z.ZodString>;
}> = z.object({
  HOME: z
    .string()
    .optional()
    .describe("The home folder the token store is under (default: the user's)"),
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe(
      "Where the CLI's config folder, which holds the token store, is (default: ~/.config)",
    ),
});

export const storeDir = (cli: CliInfo, env: StoreEnv): string =>
  join(configDir(cli, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }), "auth");

export const STORE_UNREADABLE =
  "The token store cannot be read: its folder or a file in it is damaged, not readable, or not a plain folder and file.";
