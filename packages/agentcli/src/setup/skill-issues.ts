import { realpathSync } from "node:fs";
import { join, sep } from "node:path";

import type { Cli } from "../index.ts";
import { isShipped } from "../internal/manifest.ts";
import {
  type Declaration,
  declaredSkillIssues,
  pathIssue,
  readDeclaration,
  type SkillFileKind,
  skillFileProblem,
} from "./declared.ts";
import { deniedSync, skillInvalid } from "./errors.ts";
import { runningDir } from "./package.ts";
import { isRegularFile, jsRealpathOf, type Present, presentAt } from "./what-is-at.ts";

const presentOf = (path: string): Present | null => deniedSync(path, () => presentAt(path));

const realpathOrNull = (path: string): string | null => deniedSync(path, () => jsRealpathOf(path));

const isSymlink = (path: string): boolean => presentOf(path)?.kind === "link";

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
  const found = presentOf(skillFile);
  if (found === null) return "missing";
  if (found.kind === "link") return "link";
  return isRegularFile(found) ? "file" : "other";
};

const fileIssues = (
  packageDir: string,
  files: readonly string[] | null,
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

/** What is wrong with the Skills the `Cli`'s `package.json` declares in `agentcli.skills`; empty when nothing is. Throws on a `Cli` created with `version`. */
export const skillIssues = ({ info }: Cli): string[] =>
  skillIssuesAt(runningDir(info, "skillIssues"));

export function skillIssuesAt(packageDir: string): string[] {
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

export const installedSkills = (packageDir: string): readonly string[] =>
  installedSkillsOf(packageDir, readDeclaration(packageDir));

export function installedSkillsOf(packageDir: string, declaration: Declaration): readonly string[] {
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
