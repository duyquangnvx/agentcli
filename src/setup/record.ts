import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import {
  configDirOf,
  InvalidSkillsRecord,
  readSkillsRecord,
  type SkillsRecord,
  skillsRecordPath,
} from "../home.ts";
import { deniedAsWriteDenied, recordInvalid, skillConflict } from "./errors.ts";
import { exists, type SkillPlan } from "./skills.ts";

export type { SkillsRecord } from "../home.ts";

export const recordEnv: z.ZodObject<{ XDG_CONFIG_HOME: z.ZodOptional<z.ZodString> }> = z.object({
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe(
      "Holds the CLI's config folder, where skills.json records the Skills. Default ~/.config.",
    ),
});

export const recordPathOf = (
  cliName: string,
  env: { readonly XDG_CONFIG_HOME?: string | undefined },
  home: string,
): string => skillsRecordPath(configDirOf(cliName, env, home));

export async function readRecord(path: string, cliName: string): Promise<SkillsRecord | null> {
  try {
    return await deniedAsWriteDenied(() => readSkillsRecord(path), path);
  } catch (error) {
    if (error instanceof InvalidSkillsRecord) throw recordInvalid(path, cliName, error);
    throw error;
  }
}

export async function writeRecord(path: string, record: SkillsRecord): Promise<void> {
  await deniedAsWriteDenied(async () => {
    await mkdir(dirname(path), { recursive: true });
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
