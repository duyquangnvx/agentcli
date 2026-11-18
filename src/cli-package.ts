import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { z } from "zod";

export interface Skill {
  readonly name: string;
  /** Absolute path of the folder holding `SKILL.md`. */
  readonly path: string;
}

/** What a CLI knows about itself, on every command's `ctx.cli`. */
export interface CliInfo {
  readonly name: string;
  readonly version: string;
  /** The package root, or null when `createCli` was given a `version` instead. */
  readonly packageDir: string | null;
  readonly skills: readonly Skill[];
  /** Absolute path of the declared docs folder, or null when none is declared. */
  readonly docs: string | null;
}

const Manifest = z.object({
  version: z.string().min(1),
  files: z.array(z.string()).optional(),
  agentcli: z
    .strictObject({
      skills: z.array(z.string().min(1)).optional(),
      docs: z.string().min(1).optional(),
    })
    .optional(),
});

export interface CliPackage {
  readonly info: CliInfo;
  readonly issues: readonly string[];
}

const GLOB = /[*?[\]{}!]/;

const normalize = (path: string): string => posix.normalize(path).replace(/\/$/, "");

/** npm ships a path when a `files` entry is it or a folder above it; a glob counts as covering, unmatched. */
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

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function skillIssues(packageDir: string, declared: readonly string[]): string[] {
  const named = new Map<string, string>();
  return declared.flatMap((skill) => {
    const issues: string[] = [];
    const dir = join(packageDir, skill);
    if (!isFile(join(dir, "SKILL.md"))) issues.push(`Skill "${skill}" has no SKILL.md.`);
    if (existsSync(join(dir, "docs")))
      issues.push(
        `Skill "${skill}" holds a docs folder; put docs in the folder agentcli.docs declares.`,
      );
    const name = basename(skill);
    const earlier = named.get(name);
    if (earlier) issues.push(`Skills "${earlier}" and "${skill}" share the name "${name}".`);
    else named.set(name, skill);
    return issues;
  });
}

export function readCliPackage(name: string, givenDir: string): CliPackage {
  const packageDir = resolve(givenDir);
  const path = join(packageDir, "package.json");
  const parsed = Manifest.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) {
    return {
      info: { name, version: "", packageDir, skills: [], docs: null },
      issues: [`${path}: ${z.prettifyError(parsed.error)}`],
    };
  }
  const { version, files, agentcli = {} } = parsed.data;
  const declaredSkills = (agentcli.skills ?? []).map(normalize);
  const declaredDocs = agentcli.docs === undefined ? undefined : normalize(agentcli.docs);
  const declared = [...declaredSkills, ...(declaredDocs === undefined ? [] : [declaredDocs])];
  const issues = [
    ...skillIssues(packageDir, declaredSkills),
    ...(declaredDocs !== undefined && !isFolder(join(packageDir, declaredDocs))
      ? [`Docs folder "${declaredDocs}" does not exist.`]
      : []),
    ...declared
      .filter((declaredPath) => !isShipped(declaredPath, files))
      .map(
        (declaredPath) => `"${declaredPath}" is not in "files", so the published package lacks it.`,
      ),
  ];
  const skills = declaredSkills.map((skill) => ({
    name: basename(skill),
    path: join(packageDir, skill),
  }));
  const docs = declaredDocs === undefined ? null : join(packageDir, declaredDocs);
  return { info: { name, version, packageDir, skills, docs }, issues };
}
