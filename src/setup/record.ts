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
import { exists, isUnchanged, type SkillPlan } from "./skills.ts";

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

type RecordedSkill = SkillsRecord["skills"][string];

/** Whether `path` may be written: absent, or recorded and, for a link, still pointing at its recorded copy. */
const isOurs = async (path: string, entry: RecordedSkill | undefined): Promise<boolean> => {
  if (!(await exists(path))) return true;
  if (entry === undefined) return false;
  return path === entry.copy || (await isUnchanged(path, entry));
};

/** Fails as SKILL_CONFLICT on the first copy or link path of `skills` that exists and `record` does not hold, or a recorded link no longer pointing at its copy. */
export async function assertNoConflict(
  skills: readonly SkillPlan[],
  record: SkillsRecord | null,
  cliName: string,
): Promise<void> {
  const owners = new Map(
    Object.values(record?.skills ?? {}).flatMap((entry) =>
      [entry.copy, ...entry.links].map((path) => [path, entry] as const),
    ),
  );
  for (const path of skills.flatMap(({ copy, links }) => [copy, ...links])) {
    if (!(await deniedAsWriteDenied(() => isOurs(path, owners.get(path)), path))) {
      throw skillConflict(path, cliName);
    }
  }
}
