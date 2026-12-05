import { z } from "zod";

import { homeFolder } from "./internal/home.ts";
import { xdgDir } from "./internal/xdg.ts";

/** Variables as a process holds them. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

/** The variables `configDir` reads, for the `env` of every command or resource that finds the config folder, so one CLI can hold several of them. */
export const ConfigDirEnv: z.ZodObject<{
  HOME: z.ZodOptional<z.ZodString>;
  XDG_CONFIG_HOME: z.ZodOptional<z.ZodString>;
}> = z.object({
  HOME: z
    .string()
    .optional()
    .describe(
      "The home folder; a relative one counts from the working folder (default: the user's)",
    ),
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe(
      "Where the CLI's config folder is, an absolute path; a relative one is ignored (default: ~/.config)",
    ),
});

/** The CLI's config folder: `$XDG_CONFIG_HOME/<name>` when that is an absolute path, else `$HOME/.config/<name>`, a relative `HOME` counted from the process's working folder. Throws when `env` has neither; `cli.main` always sets `HOME`. */
export function configDir(cli: { readonly name: string }, env: EnvSource): string {
  const dir = xdgDir("config", cli.name, env, homeFolder(env));
  if (dir === undefined) {
    throw new Error(
      "configDir: expected HOME or an absolute XDG_CONFIG_HOME in env, got neither; under cli.run, pass one in options.env.",
    );
  }
  return dir;
}
