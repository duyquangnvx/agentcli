import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { z } from "zod";

import {
  AgentcliFields,
  type Cli,
  type CliInfo,
  DOCS_ENTRY,
  normalizePackagePath,
} from "../index.ts";
import { parseJson } from "../internal/json.ts";
import { npxLatest, registryFlag } from "../internal/registry.ts";
import { isDenied, writeDenied } from "./errors.ts";

const InstalledManifest = z.object({
  version: z.string().min(1),
  agentcli: AgentcliFields.optional(),
});

export interface Package {
  readonly name: string;
  readonly version: string;
  readonly registry: string | null;
  readonly registryFlags: readonly string[];
}

export interface InstalledPackage {
  readonly version: string;
  readonly changelog: string | null;
}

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

export function readInstalled(dir: string): InstalledPackage {
  const path = join(dir, "package.json");
  const parsed = InstalledManifest.safeParse(readManifest(path));
  if (!parsed.success) {
    throw new Error(`${path} needs a "version": ${z.prettifyError(parsed.error)}`);
  }
  const { version, agentcli } = parsed.data;
  return {
    version,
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

export function runningDir({ name, packageDir }: CliInfo, reader: string): string {
  if (packageDir === null) {
    throw new Error(
      `${reader} reads the CLI's package: create "${name}" with createCli's packageFrom option.`,
    );
  }
  return packageDir;
}

export interface RunningPackage extends Package {
  readonly packageDir: string;
}

export function runningPackage(cli: CliInfo, reader: string): RunningPackage {
  const packageDir = runningDir(cli, reader);
  if (cli.packageName === null) {
    throw new Error(
      `${reader} installs the CLI by its package name, but ${join(packageDir, "package.json")} declares no "name".`,
    );
  }
  return { ...packageOf(cli.packageName, cli.version, cli.registry), packageDir };
}

export const setupLineFor = ({ name, registry }: Package): string =>
  `${npxLatest(name, registry)} setup`;

/** The command that installs `cli` and its Skills on a machine with nothing installed. */
export const setupLineOf = ({ info }: Cli): string =>
  setupLineFor(runningPackage(info, "setupLineOf"));

const BinManifest = z.object({
  name: z.string().min(1),
  bin: z.union([z.string().min(1), z.record(z.string(), z.string())]).optional(),
});

export interface SkillHeaderOptions {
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

function assertBin(path: string, bin: string): void {
  const parsed = BinManifest.safeParse(readManifest(path));
  if (!parsed.success) {
    throw new Error(`${path} cannot give a Skill Header: ${z.prettifyError(parsed.error)}`);
  }
  const { name, bin: declared } = parsed.data;
  const bins = typeof declared === "string" ? [unscoped(name)] : Object.keys(declared ?? {});
  if (bins.length === 0) {
    throw new Error(`${path} declares no "bin", so a Skill has no command to call.`);
  }
  if (!bins.includes(bin)) {
    throw new Error(`${path} declares no bin "${bin}"; its bins are ${bins.join(", ")}.`);
  }
}

const packagePath = (packageDir: string, path: string): string =>
  relative(packageDir, path).split(sep).join("/");

/** The Skill Header for `cli`: the Skill asks the installed CLI for its docs folder each time it loads, and gives the Setup Line when the CLI is missing. */
export function skillHeaderOf({ info }: Cli, options: SkillHeaderOptions = {}): SkillHeader {
  const pkg = runningPackage(info, "skillHeaderOf");
  const { packageDir } = pkg;
  const path = join(packageDir, "package.json");
  const bin = info.name;
  const { name } = pkg;
  assertBin(path, bin);
  if (info.docs === null) {
    throw new Error(`${path} declares no "agentcli.docs", so a Skill has no docs to point at.`);
  }
  const docs = packagePath(packageDir, info.docs);
  const changelog = info.changelog === null ? null : packagePath(packageDir, info.changelog);
  const start = options.start ?? DOCS_ENTRY;
  const setupLine = setupLineFor(pkg);
  return {
    frontmatter: [
      `allowed-tools: Bash(${bin} --version)`,
      `Read(//**/node_modules/${name}/${docs}/**)`,
      ...(changelog === null ? [] : [`Read(//**/node_modules/${name}/${changelog})`]),
    ].join(" "),
    body: [
      `!\`${bin} --version 2>&1 || echo "${bin}: not installed"\``,
      `Before any other \`${bin}\` command, read the folder the \`docs\` field above names, starting with its \`${start}\`: it holds the steps to follow and what to do on each error. If the line above shows as a command rather than its output, run \`${bin} --version\` yourself.`,
      `If it shows \`upToDate: false\`, tell the user that the version in its \`latest\` field is out and that \`${bin} update\` installs it; do not run \`${bin} update\` yourself.`,
      `If that says ${bin} is not installed, or names no docs folder, run \`${setupLine}\`, which installs the CLI and this Skill; a bare \`npx ${bin}\` runs whatever npm package holds the name. When a sandbox refuses it, ask the user to type that line with \`!\`. Under nvm each Node has its own global packages, so when the user says it is installed, ask which Node their terminal runs.`,
      ...(changelog === null
        ? []
        : [
            `When asked what is new in \`${bin}\`, or after \`${bin} update\`, read the file the \`changelog\` field above names.`,
          ]),
    ].join("\n\n"),
  };
}
