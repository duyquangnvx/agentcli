import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, parse, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { errnoOf } from "./internal/guards.ts";
import { parseJson } from "./internal/json.ts";

/** What a CLI knows about itself, on every command's `ctx.cli`. */
export interface CliInfo {
  readonly name: string;
  readonly version: string;
  readonly packageName: string | null;
  /** The package root, absolute, or null when `createCli` was given a `version` instead. */
  readonly packageDir: string | null;
  readonly registry: string | null;
  /** The declared docs folder, absolute, or null when none is declared. */
  readonly docs: string | null;
  /** The declared changelog, absolute, or null when none is declared. */
  readonly changelog: string | null;
}

interface DocFile {
  /** Relative to the docs folder. */
  readonly path: string;
  /** The file's first heading, or null when it has none. */
  readonly title: string | null;
}

export interface Docs {
  /** The docs folder, absolute. */
  readonly path: string;
  /** The Markdown files directly in the docs folder, by name. */
  readonly files: readonly DocFile[];
}

// `agentcli.skills` belongs to the setup package, so a plain object drops it unread, whatever its shape.
export const AgentcliFields: z.ZodObject<{
  docs: z.ZodOptional<z.ZodString>;
  changelog: z.ZodOptional<z.ZodString>;
}> = z.object({
  docs: z.string().min(1).optional(),
  changelog: z.string().min(1).optional(),
});

const Manifest = z.object({
  name: z.string().min(1).optional(),
  version: z.string().min(1),
  files: z.array(z.string()).optional(),
  publishConfig: z.object({ registry: z.string().min(1).optional() }).optional(),
  agentcli: AgentcliFields.optional(),
});

/** A package read whole, or the issues that kept it from being read. */
export type CliPackage =
  | { readonly kind: "read"; readonly info: CliInfo; readonly docs: Docs | null }
  | { readonly kind: "invalid"; readonly issues: readonly string[] };

const issueLine = (issue: z.core.$ZodIssue): string =>
  `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`;

/** A path relative to the package root, as `package.json` declares it, without `./` or a trailing slash. */
export const normalizePackagePath = (path: string): string =>
  posix.normalize(path).replace(/\/$/, "");

/** The file in the docs folder a Skill Header sends agents to first, unless the Skill names another. */
export const DOCS_ENTRY = "README.md";

const GLOB = /[*?[\]{}!]/;

/** Whether npm ships `path`, relative to the package root: a `files` entry is it or a folder above it, any glob counts as covering it unmatched, and no `files` field ships everything. */
export function isShipped(path: string, files: readonly string[] | undefined): boolean {
  if (files === undefined) return true;
  const shipped = normalizePackagePath(path);
  return files.some((entry) => {
    if (GLOB.test(entry)) return true;
    const folder = normalizePackagePath(entry);
    return shipped === folder || shipped.startsWith(`${folder}/`);
  });
}

const isInside = (path: string, folder: string): boolean =>
  realpathSync(path).startsWith(`${realpathSync(folder)}${sep}`);

const isFolder = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

type Parsed =
  | { readonly kind: "parsed"; readonly json: unknown }
  | { readonly kind: "invalid"; readonly issue: string };

function parseFile(path: string): Parsed {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (errnoOf(error) !== "ENOENT") throw error;
    return { kind: "invalid", issue: `${path} cannot be read: it does not exist.` };
  }
  const parsed = parseJson(text);
  return parsed.kind === "json"
    ? { kind: "parsed", json: parsed.value }
    : { kind: "invalid", issue: `${path} is not JSON: ${parsed.error.message}` };
}

// CommonMark: an ATX heading is up to six `#` and a space, a closing `#` run counts only after whitespace, a fence opens with three backticks or tildes, and only a bare run of the same character, as long or longer, closes it.
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?[ \t]*$/;
const CLOSING_HASHES = /(?:^|[ \t]+)#+$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function firstHeading(markdown: string): string | null {
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence !== undefined) {
      const closing = CLOSING_FENCE.exec(line)?.[1];
      if (closing?.startsWith(fence.charAt(0)) && closing.length >= fence.length) fence = undefined;
      continue;
    }
    const marker = FENCE.exec(line)?.[1];
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    const title = HEADING.exec(line)?.[1]?.replace(CLOSING_HASHES, "").trim();
    if (title) return title;
  }
  return null;
}

function readDocs(path: string): Docs {
  const files = readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .toSorted()
    .map((name) => ({
      path: name,
      title: firstHeading(readFileSync(join(path, name), "utf8")),
    }));
  return { path, files };
}

interface Checked {
  readonly path: string;
  readonly issues: readonly string[];
}

const placementIssues = (
  label: string,
  declared: string,
  path: string,
  packageDir: string,
  files: readonly string[] | undefined,
): string[] => {
  if (!isInside(path, packageDir)) {
    return [`${label} "${declared}" is outside the package, so it cannot ship.`];
  }
  return isShipped(declared, files)
    ? []
    : [`"${declared}" is not in "files", so the published package lacks it.`];
};

function checkDocs(
  packageDir: string,
  files: readonly string[] | undefined,
  given: string,
): Checked {
  const declared = normalizePackagePath(given);
  const path = join(packageDir, declared);
  if (!isFolder(path)) return { path, issues: [`Docs folder "${declared}" does not exist.`] };
  const entry = isFile(join(path, DOCS_ENTRY))
    ? []
    : [
        `Docs folder "${declared}" has no ${DOCS_ENTRY}, the file a Skill tells agents to read first.`,
      ];
  return {
    path,
    issues: [...placementIssues("Docs folder", declared, path, packageDir, files), ...entry],
  };
}

function checkChangelog(
  packageDir: string,
  files: readonly string[] | undefined,
  given: string,
): Checked {
  const declared = normalizePackagePath(given);
  const path = join(packageDir, declared);
  const found = statSync(path, { throwIfNoEntry: false });
  if (found === undefined) return { path, issues: [`Changelog "${declared}" does not exist.`] };
  if (!found.isFile()) return { path, issues: [`Changelog "${declared}" is not a file.`] };
  return { path, issues: placementIssues("Changelog", declared, path, packageDir, files) };
}

type Start =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "invalid"; readonly issue: string };

const notAPath = (from: string | URL, reason?: string): Start => ({
  kind: "invalid",
  issue: `packageFrom must be a file: URL or an absolute path, got "${String(from)}"${reason === undefined ? "" : ` (${reason})`}.`,
});

const isRootedWithDrive = (path: string): boolean =>
  isAbsolute(path) && (process.platform !== "win32" || parse(path).root.length > 1);

function absolutePathOf(from: string | URL): Start {
  if (typeof from === "string" && isRootedWithDrive(from))
    return { kind: "path", path: resolve(from) };
  const url = from instanceof URL ? from : URL.parse(from);
  if (url?.protocol !== "file:") return notAPath(from);
  try {
    return { kind: "path", path: fileURLToPath(url) };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return notAPath(from, error.message);
  }
}

function packageDirAbove(folder: string): string | null {
  if (isFile(join(folder, "package.json"))) return folder;
  const parent = dirname(folder);
  return parent === folder ? null : packageDirAbove(parent);
}

export function readPackage(
  name: string,
  from: string | URL,
  registry: string | undefined,
): CliPackage {
  const start = absolutePathOf(from);
  if (start.kind === "invalid") return { kind: "invalid", issues: [start.issue] };
  const packageDir = packageDirAbove(start.path);
  return packageDir === null
    ? { kind: "invalid", issues: [`No package.json in ${start.path} or any folder above it.`] }
    : readPackageAt(name, packageDir, registry);
}

function readPackageAt(name: string, packageDir: string, registry: string | undefined): CliPackage {
  const path = join(packageDir, "package.json");
  const file = parseFile(path);
  if (file.kind === "invalid") return { kind: "invalid", issues: [file.issue] };
  const parsed = Manifest.safeParse(file.json);
  if (!parsed.success) {
    return {
      kind: "invalid",
      issues: parsed.error.issues.map((issue) => `${path}: ${issueLine(issue)}`),
    };
  }
  const { name: packageName = null, version, files, publishConfig, agentcli = {} } = parsed.data;
  const docs = agentcli.docs === undefined ? null : checkDocs(packageDir, files, agentcli.docs);
  const changelog =
    agentcli.changelog === undefined ? null : checkChangelog(packageDir, files, agentcli.changelog);
  const issues = [...(docs?.issues ?? []), ...(changelog?.issues ?? [])];
  if (issues.length) return { kind: "invalid", issues };
  const info = {
    name,
    version,
    packageName,
    packageDir,
    registry: registry ?? publishConfig?.registry ?? null,
    docs: docs?.path ?? null,
    changelog: changelog?.path ?? null,
  };
  return { kind: "read", info, docs: docs === null ? null : readDocs(docs.path) };
}
