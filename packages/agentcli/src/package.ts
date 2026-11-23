import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, posix, resolve, sep } from "node:path";
import { z } from "zod";
import { errnoOf } from "./errors.ts";

/** What a CLI knows about itself, on every command's `ctx.cli`. */
export interface CliInfo {
  readonly name: string;
  readonly version: string;
  /** The package root, absolute, or null when `createCli` was given a `version` instead. */
  readonly packageDir: string | null;
  /** The declared docs folder, absolute, or null when none is declared. */
  readonly docs: string | null;
}

export interface DocFile {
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
const Manifest = z.object({
  version: z.string().min(1),
  files: z.array(z.string()).optional(),
  agentcli: z.object({ docs: z.string().min(1).optional() }).optional(),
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
  try {
    return { kind: "parsed", json: JSON.parse(text) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: "invalid", issue: `${path} is not JSON: ${error.message}` };
  }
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
    .sort()
    .map((name) => ({
      path: name,
      title: firstHeading(readFileSync(join(path, name), "utf8")),
    }));
  return { path, files };
}

/** Reads `version` and `agentcli.docs` from the `package.json` in `givenDir`, and the docs folder's top-level files. */
export function readPackage(name: string, givenDir: string): CliPackage {
  const packageDir = resolve(givenDir);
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
  const { version, files, agentcli = {} } = parsed.data;
  if (agentcli.docs === undefined) {
    return { kind: "read", info: { name, version, packageDir, docs: null }, docs: null };
  }
  const declared = normalizePackagePath(agentcli.docs);
  const docs = join(packageDir, declared);
  if (!isFolder(docs))
    return { kind: "invalid", issues: [`Docs folder "${declared}" does not exist.`] };
  if (!isInside(docs, packageDir)) {
    const issue = `Docs folder "${declared}" is outside the package, so it cannot ship.`;
    return { kind: "invalid", issues: [issue] };
  }
  const issues = [
    ...(isShipped(declared, files)
      ? []
      : [`"${declared}" is not in "files", so the published package lacks it.`]),
    ...(isFile(join(docs, DOCS_ENTRY))
      ? []
      : [
          `Docs folder "${declared}" has no ${DOCS_ENTRY}, the file a Skill tells agents to read first.`,
        ]),
  ];
  if (issues.length) return { kind: "invalid", issues };
  return { kind: "read", info: { name, version, packageDir, docs }, docs: readDocs(docs) };
}
