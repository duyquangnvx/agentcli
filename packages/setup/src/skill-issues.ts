import { lstatSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { isShipped } from "@duyquangnvx/agentcli";
import { duplicateIssues, pathIssue, readDeclaration } from "./declared.ts";
import { deniedSync, isNothingThere, skillInvalid } from "./errors.ts";

const isFile = (path: string): boolean =>
  deniedSync(path, () => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false);

const isThere = (path: string): boolean =>
  deniedSync(path, () => lstatSync(path, { throwIfNoEntry: false }) !== undefined);

const realpathOrNull = (path: string): string | null =>
  deniedSync(path, () => {
    try {
      return realpathSync(path);
    } catch (error) {
      if (isNothingThere(error)) return null;
      throw error;
    }
  });

const isSymlink = (path: string): boolean =>
  deniedSync(path, () => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false);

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
    ...(isThere(join(dir, "docs"))
      ? [`Skill "${skill}" holds a docs folder; put docs in the folder agentcli.docs declares.`]
      : []),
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

/** The Skills the package installed in `packageDir` declares; it fails as SKILL_INVALID on a declaration that cannot install, and leaves a missing SKILL.md to the sync. */
export function installedSkills(packageDir: string): readonly string[] {
  const declaration = readDeclaration(packageDir);
  if (declaration.kind === "invalid") {
    throw skillInvalid(declaration.issues, `The installed ${packageDir}`);
  }
  const { skills } = declaration;
  const issues = [
    ...skills.flatMap((skill) => pathIssue(skill) ?? outsideIssue(packageDir, skill)),
    ...duplicateIssues(skills),
  ];
  if (issues.length > 0) throw skillInvalid(issues, `The installed ${packageDir}`);
  return skills;
}
