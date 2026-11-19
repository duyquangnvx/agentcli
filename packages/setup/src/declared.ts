import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export interface AgentcliField {
  readonly skills?: readonly string[] | undefined;
}

export const AgentcliField: z.ZodType<AgentcliField> = z.object({
  skills: z.array(z.string().min(1)).optional(),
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

/** The Skill folders `package.json` in `packageDir` declares in `agentcli.skills`, relative to it, and its `files`. */
export function readDeclaration(packageDir: string): Declaration {
  const path = join(packageDir, "package.json");
  const parsed = Declaring.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) {
    return { kind: "invalid", issues: parsed.error.issues.map((issue) => issueLine(path, issue)) };
  }
  return {
    kind: "read",
    skills: parsed.data.agentcli?.skills ?? [],
    files: parsed.data.files,
  };
}

/** The Skill folders the package in `packageDir` declares; a declaration of the wrong shape is the Author's bug. */
export function declaredSkills(packageDir: string): readonly string[] {
  const declaration = readDeclaration(packageDir);
  if (declaration.kind === "invalid") throw new Error(declaration.issues.join("\n"));
  return declaration.skills;
}
