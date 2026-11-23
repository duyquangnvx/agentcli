import { lstatSync, realpathSync, type Stats } from "node:fs";
import { join, sep } from "node:path";
import { isShipped } from "../index.ts";
import {
  declaredSkillIssues,
  pathIssue,
  readDeclaration,
  type SkillFileKind,
  skillFileProblem,
} from "./declared.ts";
import { deniedSync, isNothingThere, skillInvalid } from "./errors.ts";

const reachable = <T>(path: string, read: () => T): T | null =>
  deniedSync(path, () => {
    try {
      return read();
    } catch (error) {
      if (isNothingThere(error)) return null;
      throw error;
    }
  });

const lstatOf = (path: string): Stats | null => reachable(path, () => lstatSync(path));

const realpathOrNull = (path: string): string | null => reachable(path, () => realpathSync(path));

const isSymlink = (path: string): boolean => lstatOf(path)?.isSymbolicLink() ?? false;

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

const skillFileKind = (skillFile: string): SkillFileKind => {
  const found = lstatOf(skillFile);
  if (found === null) return "missing";
  if (found.isSymbolicLink()) return "link";
  return found.isFile() ? "file" : "other";
};

const fileIssues = (
  packageDir: string,
  files: readonly string[] | undefined,
  skill: string,
): string[] => {
  const dir = join(packageDir, skill);
  const outside = outsideIssue(packageDir, skill);
  if (outside.length > 0) return outside;
  const skillFile = skillFileProblem(skill, skillFileKind(join(dir, "SKILL.md")));
  return [
    ...(skillFile === null ? [] : [skillFile]),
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
    ...declaredSkillIssues(skills),
    ...skills
      .filter((skill) => pathIssue(skill) === undefined)
      .flatMap((skill) => fileIssues(packageDir, files, skill)),
  ];
}

/** The Skills the installed package in `packageDir` declares, or SKILL_INVALID naming what is wrong with them. */
export function installedSkills(packageDir: string): readonly string[] {
  const declaration = readDeclaration(packageDir);
  if (declaration.kind === "invalid") {
    throw skillInvalid(declaration.issues, `The installed ${packageDir}`);
  }
  const { skills } = declaration;
  const issues = [
    ...declaredSkillIssues(skills),
    ...skills
      .filter((skill) => pathIssue(skill) === undefined)
      .flatMap((skill) => outsideIssue(packageDir, skill)),
  ];
  if (issues.length > 0) throw skillInvalid(issues, `The installed ${packageDir}`);
  return skills;
}
