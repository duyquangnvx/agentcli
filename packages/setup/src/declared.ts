import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { z } from "zod";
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
      readonly docs: string | undefined;
      readonly files: readonly string[] | undefined;
    }
  | { readonly kind: "invalid"; readonly issues: readonly string[] };

const issueLine = (path: string, issue: z.core.$ZodIssue): string =>
  `${path}: ${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`;

/** The Skill folders and docs folder `package.json` in `packageDir` declares in `agentcli`, relative to it, and its `files`. */
export function readDeclaration(packageDir: string): Declaration {
  const path = join(packageDir, "package.json");
  const text = deniedSync(path, () => readFileSync(path, "utf8"));
  const parsed = Declaring.safeParse(JSON.parse(text));
  if (!parsed.success) {
    return { kind: "invalid", issues: parsed.error.issues.map((issue) => issueLine(path, issue)) };
  }
  return {
    kind: "read",
    skills: parsed.data.agentcli?.skills ?? [],
    docs: parsed.data.agentcli?.docs,
    files: parsed.data.files,
  };
}

const PARENT = "..";

/** The name a Skill installs under: its folder's base name, or null when that is not one plain path segment. */
export const skillNameOf = (skill: string): string | null => {
  const name = posix.basename(posix.normalize(skill));
  return isSkillName(name) ? name : null;
};

// A record keyed by these names would not survive a parse into a plain object.
const OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const isSkillName = (name: string): boolean =>
  name !== "" && name !== "." && name !== PARENT && !/[/\\\0]/.test(name) && !OBJECT_KEYS.has(name);

/** The issue with where `skill` is declared, without looking at the files, or undefined when there is none. */
export const pathIssue = (skill: string): string | undefined => {
  if (skill.includes("\\")) return `Skill "${skill}" holds a backslash; declare paths with /.`;
  const normalized = posix.normalize(skill);
  if (posix.isAbsolute(skill) || normalized === PARENT || normalized.startsWith(`${PARENT}/`)) {
    return `Skill "${skill}" is not a folder inside the package.`;
  }
  if (skillNameOf(skill) === null)
    return `Skill "${skill}" has no folder name to install it under.`;
  return undefined;
};

export const duplicateIssues = (skills: readonly string[]): string[] =>
  skills.flatMap((skill, i) => {
    const name = skillNameOf(skill)?.toLowerCase() ?? null;
    const earlier = skills
      .slice(0, i)
      .find((other) => name !== null && skillNameOf(other)?.toLowerCase() === name);
    return earlier === undefined
      ? []
      : [`Skills "${earlier}" and "${skill}" share the name "${name}".`];
  });

/** What is wrong with a list of declared Skill paths, whether a manifest or the registry declares it. */
export const declarationIssues = (skills: readonly string[]): string[] => [
  ...skills.flatMap((skill) => pathIssue(skill) ?? []),
  ...duplicateIssues(skills),
];
