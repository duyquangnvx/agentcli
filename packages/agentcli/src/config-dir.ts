import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

/** Variables as a process holds them. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

/** The variables `configDir` reads, for the `env` of every command or resource that finds the config folder, so one CLI can hold several of them. */
export const ConfigDirEnv: z.ZodObject<{
  HOME: z.ZodOptional<z.ZodString>;
  XDG_CONFIG_HOME: z.ZodOptional<z.ZodString>;
}> = z.object({
  HOME: z.string().optional().describe("The home folder (default: the user's)"),
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe("Where the CLI's config folder is (default: ~/.config)"),
});

/** The CLI's config folder: `$XDG_CONFIG_HOME/<name>` when that is set and not empty, else `$HOME/.config/<name>`, with the user's home folder when `HOME` is unset or empty. */
export function configDir(cli: { readonly name: string }, env: EnvSource): string {
  const { XDG_CONFIG_HOME, HOME } = env;
  return join(XDG_CONFIG_HOME || join(HOME || homedir(), ".config"), cli.name);
}
