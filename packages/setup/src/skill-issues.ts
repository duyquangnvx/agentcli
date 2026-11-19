import { lstatSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { isShipped } from "@duyquangnvx/agentcli";
import { readDeclaration } from "./declared.ts";

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const issuesOf = (
  packageDir: string,
  files: readonly string[] | undefined,
  skill: string,
): string[] => {
  const dir = join(packageDir, skill);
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

const duplicateNames = (skills: readonly string[]): string[] =>
  skills.flatMap((skill, i) => {
    const earlier = skills.slice(0, i).find((other) => basename(other) === basename(skill));
    return earlier === undefined
      ? []
      : [`Skills "${earlier}" and "${skill}" share the name "${basename(skill)}".`];
  });

/** What is wrong with the Skills `package.json` in `packageDir` declares in `agentcli.skills`; empty when nothing is. */
export function skillIssues(packageDir: string): string[] {
  const declaration = readDeclaration(packageDir);
  if (declaration.kind === "invalid") return [...declaration.issues];
  const { skills, files } = declaration;
  return [
    ...skills.flatMap((skill) => issuesOf(packageDir, files, skill)),
    ...duplicateNames(skills),
  ];
}
