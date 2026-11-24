import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { AgentcliFields, DOCS_ENTRY, normalizePackagePath } from "../index.ts";
import { parseJson } from "../internal/json.ts";
import { isDenied, writeDenied } from "./errors.ts";

const Manifest = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  publishConfig: z.object({ registry: z.string().min(1).optional() }).optional(),
  agentcli: AgentcliFields.optional(),
});

export interface Package {
  readonly name: string;
  readonly version: string;
  readonly registry: string | null;
  readonly registryFlags: readonly string[];
}

export interface ReadPackage extends Package {
  readonly changelog: string | null;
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

const readManifest = (path: string): unknown => {
  const parsed = parseJson(readDenied(path));
  if (parsed.kind === "not-json") {
    throw new Error(`${path} is not JSON: ${parsed.error.message}`, { cause: parsed.error });
  }
  return parsed.value;
};

export function readPackage(dir: string, installRegistry?: string): ReadPackage {
  const path = join(dir, "package.json");
  const parsed = Manifest.safeParse(readManifest(path));
  if (!parsed.success) {
    throw new Error(`${path} needs a "name" and a "version": ${z.prettifyError(parsed.error)}`);
  }
  const { name, version, publishConfig, agentcli } = parsed.data;
  return {
    ...packageOf(name, version, installRegistry ?? publishConfig?.registry ?? null),
    changelog:
      agentcli?.changelog === undefined
        ? null
        : join(dir, normalizePackagePath(agentcli.changelog)),
  };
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

const HeaderManifest = Manifest.extend({
  bin: z.union([z.string().min(1), z.record(z.string(), z.string())]).optional(),
});

export interface SkillHeaderOptions extends SetupLineOptions {
  /** The bin the header calls; required when `package.json` `bin` names several. */
  readonly bin?: string;
  /** The file in the docs folder the agent reads first. */
  readonly start?: string;
}

export interface SkillHeader {
  /** The `allowed-tools` line, for the Skill's frontmatter. */
  readonly frontmatter: string;
  /** The text that follows the Skill's title. */
  readonly body: string;
}

const unscoped = (name: string): string => name.replace(/^@[^/]+\//, "");

function binOf(
  path: string,
  name: string,
  declared: string | Readonly<Record<string, string>> | undefined,
  chosen: string | undefined,
): string {
  const bins = typeof declared === "string" ? [unscoped(name)] : Object.keys(declared ?? {});
  const [only, ...others] = bins;
  if (only === undefined) {
    throw new Error(`${path} declares no "bin", so a Skill has no command to call.`);
  }
  if (chosen !== undefined) {
    if (bins.includes(chosen)) return chosen;
    throw new Error(`${path} declares no bin "${chosen}"; its bins are ${bins.join(", ")}.`);
  }
  if (others.length > 0) {
    throw new Error(
      `${path} declares several bins (${bins.join(", ")}); name the one the Skill calls with the bin option.`,
    );
  }
  return only;
}

/** The Skill Header for the CLI at `packageDir`: the Skill asks the installed CLI for its docs folder each time it loads, and gives the Setup Line when the CLI is missing. */
export function skillHeaderOf(packageDir: string, options: SkillHeaderOptions = {}): SkillHeader {
  const path = join(packageDir, "package.json");
  const parsed = HeaderManifest.safeParse(readManifest(path));
  if (!parsed.success) {
    throw new Error(`${path} cannot give a Skill Header: ${z.prettifyError(parsed.error)}`);
  }
  const { name, version, publishConfig, agentcli } = parsed.data;
  const bin = binOf(path, name, parsed.data.bin, options.bin);
  if (agentcli?.docs === undefined) {
    throw new Error(`${path} declares no "agentcli.docs", so a Skill has no docs to point at.`);
  }
  const docs = normalizePackagePath(agentcli.docs);
  const changelog =
    agentcli.changelog === undefined ? null : normalizePackagePath(agentcli.changelog);
  const start = options.start ?? DOCS_ENTRY;
  const setupLine = setupLineFor(
    packageOf(name, version, options.registry ?? publishConfig?.registry ?? null),
  );
  return {
    frontmatter: [
      `allowed-tools: Bash(${bin} --version)`,
      `Read(//**/node_modules/${name}/${docs}/**)`,
      ...(changelog === null ? [] : [`Read(//**/node_modules/${name}/${changelog})`]),
    ].join(" "),
    body: [
      `!\`${bin} --version 2>&1 || echo "${bin}: not installed"\``,
      `Before any other \`${bin}\` command, read the folder the \`docs\` field above names, starting with its \`${start}\`: it holds the steps to follow and what to do on each error. If the line above shows as a command rather than its output, run \`${bin} --version\` yourself.`,
      `If that says ${bin} is not installed, or names no docs folder, run \`${setupLine}\`, which installs the CLI and this Skill; a bare \`npx ${bin}\` runs whatever npm package holds the name. When a sandbox refuses it, ask the user to type that line with \`!\`. Under nvm each Node has its own global packages, so when the user says it is installed, ask which Node their terminal runs.`,
      ...(changelog === null
        ? []
        : [
            `When asked what is new in \`${bin}\`, or after \`${bin} update\`, read the file the \`changelog\` field above names.`,
          ]),
    ].join("\n\n"),
  };
}
