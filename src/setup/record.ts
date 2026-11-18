import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deniedAsWriteDenied } from "./errors.ts";
import type { SkillPlan } from "./skills.ts";

/** What `skills.json` in the CLI's config folder holds: the version installed and the paths each Skill's sync wrote. */
export interface SkillsRecord {
  version: string;
  skills: Record<string, { copy: string; links: string[] }>;
}

export const recordPath = (configDir: string): string => join(configDir, "skills.json");

export const recordOf = (version: string, skills: readonly SkillPlan[]): SkillsRecord => ({
  version,
  skills: Object.fromEntries(skills.map(({ name, copy, links }) => [name, { copy, links }])),
});

export async function writeRecord(path: string, record: SkillsRecord): Promise<void> {
  await deniedAsWriteDenied(async () => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  }, path);
}
