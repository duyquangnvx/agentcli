import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const Manifest = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  publishConfig: z.object({ registry: z.string().min(1).optional() }).optional(),
  agentcli: z
    .object({ skills: z.array(z.string().min(1)).optional(), docs: z.string().min(1).optional() })
    .optional(),
});

export interface Package {
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** Skill folders relative to `dir`, as `agentcli.skills` declares them. */
  readonly skills: readonly string[];
  /** Absolute path of the docs folder `agentcli.docs` declares, or null. */
  readonly docs: string | null;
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
  const { name, version, publishConfig, agentcli } = parsed.data;
  const registry = installRegistry ?? publishConfig?.registry;
  return {
    dir,
    name,
    version,
    skills: agentcli?.skills ?? [],
    docs: agentcli?.docs === undefined ? null : join(dir, agentcli.docs),
    registry: registry ?? null,
    registryFlags: registry ? [registryFlag(name, registry)] : [],
  };
}

export const setupLineFor = ({ name, registryFlags }: Package): string =>
  ["npx", "-y", ...registryFlags, `${name}@latest`, "setup"].join(" ");

/** The command that installs the CLI at `packageDir` and its Skills on a machine with nothing installed. */
export const setupLineOf = (packageDir: string, { registry }: { registry?: string } = {}): string =>
  setupLineFor(readPackage(packageDir, registry));
