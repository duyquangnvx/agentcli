import { isAbsolute, join } from "node:path";

type XdgEnv = Readonly<Record<string, string | undefined>>;

const BASES = {
  config: { variable: "XDG_CONFIG_HOME", fallback: ".config" },
  cache: { variable: "XDG_CACHE_HOME", fallback: ".cache" },
} as const;

export type XdgKind = keyof typeof BASES;

export function xdgDir(kind: XdgKind, name: string, env: XdgEnv, home: string): string;
export function xdgDir(
  kind: XdgKind,
  name: string,
  env: XdgEnv,
  home: string | undefined,
): string | undefined;
export function xdgDir(
  kind: XdgKind,
  name: string,
  env: XdgEnv,
  home: string | undefined,
): string | undefined {
  const { variable, fallback } = BASES[kind];
  const value = env[variable];
  if (value !== undefined && isAbsolute(value)) return join(value, name);
  return home === undefined ? undefined : join(home, fallback, name);
}
