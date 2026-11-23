import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isDenied, writeDenied } from "./errors.ts";

const Manifest = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  publishConfig: z.object({ registry: z.string().min(1).optional() }).optional(),
});

export interface Package {
  readonly name: string;
  readonly version: string;
  readonly registry: string | null;
  readonly registryFlags: readonly string[];
}

const registryFlag = (name: string, registry: string): string => {
  const scope = name.startsWith("@") ? name.split("/")[0] : undefined;
  return scope ? `--${scope}:registry=${registry}` : `--registry=${registry}`;
};

const readDenied = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isDenied(error)) throw writeDenied(path);
    throw error;
  }
};

export function readPackage(dir: string, installRegistry?: string): Package {
  const path = join(dir, "package.json");
  const parsed = Manifest.safeParse(JSON.parse(readDenied(path)));
  if (!parsed.success) {
    throw new Error(`${path} needs a "name" and a "version": ${z.prettifyError(parsed.error)}`);
  }
  const { name, version, publishConfig } = parsed.data;
  return packageOf(name, version, installRegistry ?? publishConfig?.registry ?? null);
}

export const packageOf = (name: string, version: string, registry: string | null): Package => ({
  name,
  version,
  registry,
  registryFlags: registry === null ? [] : [registryFlag(name, registry)],
});

export const setupLineFor = ({ name, registryFlags }: Package): string =>
  ["npx", "-y", ...registryFlags, `${name}@latest`, "setup"].join(" ");

export interface SetupLineOptions {
  /** The registry `setup` installs from, when it differs from `publishConfig.registry`. */
  readonly registry?: string;
}

/** The command that installs the CLI at `packageDir` and its Skills on a machine with nothing installed. */
export const setupLineOf = (packageDir: string, { registry }: SetupLineOptions = {}): string =>
  setupLineFor(readPackage(packageDir, registry));
