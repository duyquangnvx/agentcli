import { join } from "node:path";

/** The CLI's config folder: `$XDG_CONFIG_HOME/<name>` when set and not empty, else `~/.config/<name>`. */
export function configDirOf(
  name: string,
  env: { readonly XDG_CONFIG_HOME?: string | undefined },
  home: string,
): string {
  const { XDG_CONFIG_HOME } = env;
  const base = XDG_CONFIG_HOME ? XDG_CONFIG_HOME : join(home, ".config");
  return join(base, name);
}
