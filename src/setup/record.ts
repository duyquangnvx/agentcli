import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { deniedAsWriteDenied, skillConflict } from "./errors.ts";
import { exists, type SkillPlan } from "./skills.ts";

/** What `skills.json` in the CLI's config folder holds: the version installed and the paths each Skill's sync wrote. */
export interface SkillsRecord {
  version: string;
  skills: Record<string, { copy: string; links: string[] }>;
}

const SkillsRecordSchema: z.ZodType<SkillsRecord> = z.object({
  version: z.string(),
  skills: z.record(z.string(), z.object({ copy: z.string(), links: z.array(z.string()) })),
});

export const recordEnv: z.ZodObject<{ XDG_CONFIG_HOME: z.ZodOptional<z.ZodString> }> = z.object({
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe(
      "Holds the CLI's config folder, where skills.json records the Skills. Default ~/.config.",
    ),
});

export const recordPath = (configDir: string): string => join(configDir, "skills.json");

export const recordOf = (version: string, skills: readonly SkillPlan[]): SkillsRecord => ({
  version,
  skills: Object.fromEntries(skills.map(({ name, copy, links }) => [name, { copy, links }])),
});

export async function readRecord(path: string): Promise<SkillsRecord | null> {
  const text = await deniedAsWriteDenied(async () => {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }, path);
  if (text === null) return null;
  const parsed = SkillsRecordSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`${path} is not a skills record: ${parsed.error.message}`);
  return parsed.data;
}

export async function writeRecord(path: string, record: SkillsRecord): Promise<void> {
  await deniedAsWriteDenied(async () => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  }, path);
}

/** Fails as SKILL_CONFLICT on the first copy or link path of `skills` that exists and `record` does not hold. */
export async function assertNoConflict(
  skills: readonly SkillPlan[],
  record: SkillsRecord | null,
  cliName: string,
): Promise<void> {
  const recorded = new Set(
    Object.values(record?.skills ?? {}).flatMap(({ copy, links }) => [copy, ...links]),
  );
  for (const path of skills.flatMap(({ copy, links }) => [copy, ...links])) {
    if (recorded.has(path)) continue;
    if (await deniedAsWriteDenied(() => exists(path), path)) throw skillConflict(path, cliName);
  }
}
