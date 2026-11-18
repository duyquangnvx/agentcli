import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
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

const normalize = (path: string): string => posix.normalize(path).replace(/\/$/, "");

const GLOB = /[*?[\]{}!]/;

/** npm ships a path when a `files` entry is it or a folder above it; a glob counts as covering it, unmatched. */
function isShipped(path: string, files: readonly string[] | undefined): boolean {
  if (files === undefined) return true;
  return files.some((entry) => {
    if (GLOB.test(entry)) return true;
    const folder = normalize(entry);
    return path === folder || path.startsWith(`${folder}/`);
  });
}

const isFolder = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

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

const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/m;

function readDocs(path: string): Docs {
  const files = readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      path: name,
      title: HEADING.exec(readFileSync(join(path, name), "utf8"))?.[1] ?? null,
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
  const declared = normalize(agentcli.docs);
  const docs = join(packageDir, declared);
  const issues = [
    ...(isFolder(docs) ? [] : [`Docs folder "${declared}" does not exist.`]),
    ...(isShipped(declared, files)
      ? []
      : [`"${declared}" is not in "files", so the published package lacks it.`]),
  ];
  if (issues.length) return { kind: "invalid", issues };
  return { kind: "read", info: { name, version, packageDir, docs }, docs: readDocs(docs) };
}
