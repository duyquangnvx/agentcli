import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { z } from "zod";

import { parseJson } from "../internal/json.ts";
import { deniedSync } from "./errors.ts";

export interface AgentcliField {
  readonly skills?: readonly string[] | undefined;
  readonly docs?: string | undefined;
}

export const AgentcliField: z.ZodType<AgentcliField> = z.object({
  skills: z.array(z.string().min(1)).optional(),
  docs: z.string().min(1).optional(),
});

const Declaring = z.object({
  files: z.array(z.string()).optional(),
  agentcli: AgentcliField.optional(),
});

export type Declaration =
  | {
      readonly kind: "read";
      readonly skills: readonly string[];
      readonly files: readonly string[] | undefined;
    }
  | { readonly kind: "invalid"; readonly issues: readonly string[] };

const issueLine = (path: string, issue: z.core.$ZodIssue): string =>
  `${path}: ${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`;

export function readDeclaration(packageDir: string): Declaration {
  const path = join(packageDir, "package.json");
  const text = deniedSync(path, () => readFileSync(path, "utf8"));
  const json = parseJson(text);
  if (json.kind === "not-json") {
    return { kind: "invalid", issues: [`${path} is not JSON: ${json.error.message}`] };
  }
  const parsed = Declaring.safeParse(json.value);
  if (!parsed.success) {
    return { kind: "invalid", issues: parsed.error.issues.map((issue) => issueLine(path, issue)) };
  }
  return {
    kind: "read",
    skills: parsed.data.agentcli?.skills ?? [],
    files: parsed.data.files,
  };
}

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
