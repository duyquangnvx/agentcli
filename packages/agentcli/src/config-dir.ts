import { homedir } from "node:os";
import { join } from "node:path";

/** Variables as a process holds them. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

/** The CLI's config folder: `$XDG_CONFIG_HOME/<name>` when that is set and not empty, else `~/.config/<name>`. */
export function configDir(cli: { readonly name: string }, env: EnvSource): string {
  const { XDG_CONFIG_HOME } = env;
  return join(XDG_CONFIG_HOME ? XDG_CONFIG_HOME : join(homedir(), ".config"), cli.name);
}
