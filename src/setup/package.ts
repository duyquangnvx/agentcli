import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const Manifest = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  publishConfig: z.object({ registry: z.string().min(1).optional() }).optional(),
});

export interface Package {
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** Where it installs from; null for npm's configured registry. */
  readonly registry: string | null;
  readonly registryFlags: readonly string[];
}

const registryFlag = (name: string, registry: string): string => {
  const scope = name.startsWith("@") ? name.split("/")[0] : undefined;
  return scope ? `--${scope}:registry=${registry}` : `--registry=${registry}`;
};

export function readPackage(dir: string, installRegistry?: string): Package {
  const path = join(dir, "package.json");
  const parsed = Manifest.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) {
    throw new Error(`${path} needs a "name" and a "version": ${z.prettifyError(parsed.error)}`);
  }
  const { name, version, publishConfig } = parsed.data;
  const registry = installRegistry ?? publishConfig?.registry;
  return {
    dir,
    name,
    version,
    registry: registry ?? null,
    registryFlags: registry ? [registryFlag(name, registry)] : [],
  };
}

export const setupLineOf = ({ name, registryFlags }: Package): string =>
  ["npx", "-y", ...registryFlags, `${name}@latest`, "setup"].join(" ");
