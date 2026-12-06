import { join, posix } from "node:path";

import { type ManifestRead, readManifest } from "../internal/manifest.ts";
import { deniedSync } from "./errors.ts";

export type Declaration =
  | {
      readonly kind: "read";
      readonly skills: readonly string[];
      readonly files: readonly string[] | null;
    }
  | { readonly kind: "invalid"; readonly issues: readonly string[] };

export function declarationOf(read: ManifestRead): Declaration {
  if (read.kind === "invalid") return read;
  const { skills, files } = read.manifest;
  return skills.kind === "invalid" ? skills : { kind: "read", skills: skills.paths, files };
}

export const readPackageJson = (packageDir: string): ManifestRead =>
  deniedSync(join(packageDir, "package.json"), () => readManifest(packageDir));

export const readDeclaration = (packageDir: string): Declaration =>
  declarationOf(readPackageJson(packageDir));

const PARENT = "..";

export const skillNameOf = (skill: string): string | null => {
  const name = posix.basename(posix.normalize(skill));
  return isSkillName(name) ? name : null;
};

// A record keyed by these names would not survive a parse into a plain object.
const OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const isSkillName = (name: string): boolean =>
  name !== "" && !name.startsWith(".") && !/[/\\\0]/.test(name) && !OBJECT_KEYS.has(name);

export const pathIssue = (skill: string): string | undefined => {
  if (skill.includes("\\")) return `Skill "${skill}" holds a backslash; declare paths with /.`;
  if (skill.includes("\0")) return `Skill "${skill}" holds a NUL character.`;
  const normalized = posix.normalize(skill);
  if (posix.isAbsolute(skill) || normalized === PARENT || normalized.startsWith(`${PARENT}/`)) {
    return `Skill "${skill}" is not a folder inside the package.`;
  }
  if (skillNameOf(skill) === null)
    return `Skill "${skill}" has no folder name to install it under.`;
  return undefined;
};

const duplicateIssues = (skills: readonly string[]): string[] =>
  skills.flatMap((skill, i) => {
    const name = skillNameOf(skill)?.toLowerCase() ?? null;
    const earlier = skills
      .slice(0, i)
      .find((other) => name !== null && skillNameOf(other)?.toLowerCase() === name);
    return earlier === undefined
      ? []
      : [`Skills "${earlier}" and "${skill}" share the name "${name}".`];
  });

/** What is wrong with the folder paths in `agentcli.skills`: each must name a folder inside the package, and no two folder names may match ignoring case. Empty when nothing is. */
export const declaredSkillIssues = (skills: readonly string[]): string[] => [
  ...skills.flatMap((skill) => pathIssue(skill) ?? []),
  ...duplicateIssues(skills),
];

/** What a declared Skill's `SKILL.md` is, as `lstat` or a git tree sees it. */
export type SkillFileKind = "file" | "link" | "other" | "missing";

/** Why a declared Skill's `SKILL.md` of this kind is wrong, or null when it is a regular file. A link is wrong since npm does not pack it. */
export const skillFileProblem = (skill: string, kind: SkillFileKind): string | null => {
  if (kind === "file") return null;
  if (kind === "link")
    return `Skill "${skill}" has a SKILL.md that is a symlink, which npm does not pack.`;
  if (kind === "other") return `Skill "${skill}" has a SKILL.md that is not a regular file.`;
  return `Skill "${skill}" has no SKILL.md.`;
};
