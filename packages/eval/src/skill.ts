import { cp, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

export const SKILL_NAME = "todo";
export const SKILL_FILE = "examples/todo/skills/todo/SKILL.md";
const SKILLS_FOLDER = ".claude/skills";
const DOCS = "docs";

const Declaration = z.looseObject({
  agentcli: z.looseObject({ docs: z.string().min(1).optional() }).optional(),
});

/**
 * Installs the example's Skill as a project Skill of `work`, with the docs folder its package declares copied in as
 * `docs/`, where setup links it, so the Skill's relative links resolve.
 */
export async function installSkill(example: string, work: string): Promise<void> {
  const exampleDir = dirname(example);
  const target = join(work, SKILLS_FOLDER, SKILL_NAME);
  await mkdir(dirname(target), { recursive: true });
  await cp(join(exampleDir, "skills", SKILL_NAME), target, { recursive: true, dereference: true });
  const declared = Declaration.parse(
    JSON.parse(await readFile(join(exampleDir, "package.json"), "utf8")),
  );
  const docs = declared.agentcli?.docs;
  if (docs !== undefined) {
    await cp(join(exampleDir, docs), join(target, DOCS), { recursive: true, dereference: true });
  }
}
