import { lstatSync, realpathSync, type Stats, statSync } from "node:fs";
import { join, posix, sep } from "node:path";
import { isShipped } from "@duyquangnvx/agentcli";
import { duplicateIssues, pathIssue, readDeclaration } from "./declared.ts";
import { deniedSync, errnoOf, skillInvalid } from "./errors.ts";

const UNREACHABLE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/** What `read` returns for `path`, or null when nothing can be reached there: it is missing, under a file, or behind a symlink loop. */
const reachable = <T>(path: string, read: () => T): T | null =>
  deniedSync(path, () => {
    try {
      return read();
    } catch (error) {
      if (UNREACHABLE.has(errnoOf(error) ?? "")) return null;
      throw error;
    }
  });

const statOf = (path: string): Stats | null => reachable(path, () => statSync(path));

const lstatOf = (path: string): Stats | null => reachable(path, () => lstatSync(path));

const isFile = (path: string): boolean => statOf(path)?.isFile() ?? false;

const isFolder = (path: string): boolean => statOf(path)?.isDirectory() ?? false;

const isThere = (path: string): boolean => lstatOf(path) !== null;

const realpathOrNull = (path: string): string | null => reachable(path, () => realpathSync(path));

const isSymlink = (path: string): boolean => lstatOf(path)?.isSymbolicLink() ?? false;

/** A Skill folder must be a real folder inside the package, so a copy of it holds only the package's own files. */
const outsideIssue = (packageDir: string, skill: string): string[] => {
  if (isSymlink(join(packageDir, skill))) {
    return [`Skill "${skill}" is a symlink; declare the folder it points to, inside the package.`];
  }
  const real = realpathOrNull(join(packageDir, skill));
  if (real === null) return [];
  return real.startsWith(`${realpathSync(packageDir)}${sep}`)
    ? []
    : [`Skill "${skill}" is not a folder inside the package after following links.`];
};

const DOCS = "docs";

const holdsDocs = (packageDir: string, skill: string): string[] =>
  isThere(join(packageDir, skill, DOCS))
    ? [`Skill "${skill}" holds a docs folder; put docs in the folder agentcli.docs declares.`]
    : [];

const fileIssues = (
  packageDir: string,
  files: readonly string[] | undefined,
  skill: string,
): string[] => {
  const dir = join(packageDir, skill);
  const outside = outsideIssue(packageDir, skill);
  if (outside.length > 0) return outside;
  return [
    ...(isFile(join(dir, "SKILL.md")) ? [] : [`Skill "${skill}" has no SKILL.md.`]),
    ...holdsDocs(packageDir, skill),
    ...(isShipped(skill, files)
      ? []
      : [`"${skill}" is not in "files", so the published package lacks it.`]),
  ];
};

/** What is wrong with the Skills `package.json` in `packageDir` declares in `agentcli.skills`; empty when nothing is. */
export function skillIssues(packageDir: string): string[] {
  const declaration = readDeclaration(packageDir);
  if (declaration.kind === "invalid") return [...declaration.issues];
  const { skills, files } = declaration;
  return [
    ...skills.flatMap((skill) => {
      const issue = pathIssue(skill);
      return issue === undefined ? fileIssues(packageDir, files, skill) : [issue];
    }),
    ...duplicateIssues(skills),
  ];
}

export interface InstalledDeclaration {
  readonly skills: readonly string[];
  /** The docs folder, absolute, or null when none is declared. */
  readonly docs: string | null;
}

const docsIssues = (packageDir: string, docs: string): string[] => {
  const normalized = posix.normalize(docs);
  if (
    docs.includes("\\") ||
    docs.includes("\0") ||
    posix.isAbsolute(docs) ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return [`Docs folder "${docs}" is not a folder inside the package.`];
  }
  const real = realpathOrNull(join(packageDir, docs));
  if (real === null || !isFolder(real)) return [`Docs folder "${docs}" does not exist.`];
  return real.startsWith(`${realpathSync(packageDir)}${sep}`)
    ? []
    : [`Docs folder "${docs}" is not a folder inside the package after following links.`];
};

/** The Skills and docs folder the package installed in `packageDir` declares; it fails as SKILL_INVALID on a declaration that cannot install, and leaves a missing SKILL.md to the sync. */
export function installedDeclaration(packageDir: string): InstalledDeclaration {
  const declaration = readDeclaration(packageDir);
  if (declaration.kind === "invalid") {
    throw skillInvalid(declaration.issues, `The installed ${packageDir}`);
  }
  const { skills, docs } = declaration;
  const skillIssuesOf = (skill: string): string[] => {
    const issue = pathIssue(skill) ?? outsideIssue(packageDir, skill)[0];
    if (issue !== undefined) return [issue];
    return docs === undefined ? [] : holdsDocs(packageDir, skill);
  };
  const issues = [
    ...skills.flatMap(skillIssuesOf),
    ...duplicateIssues(skills),
    ...(docs === undefined ? [] : docsIssues(packageDir, docs)),
  ];
  if (issues.length > 0) throw skillInvalid(issues, `The installed ${packageDir}`);
  return { skills, docs: docs === undefined ? null : join(packageDir, docs) };
}
