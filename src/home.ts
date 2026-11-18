import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/** The CLI's config folder: `$XDG_CONFIG_HOME/<name>` when set and not empty, else `~/.config/<name>`. */
export function configDirOf(
  name: string,
  env: { readonly XDG_CONFIG_HOME?: string | undefined },
  home: string,
): string {
  const { XDG_CONFIG_HOME } = env;
  const base = XDG_CONFIG_HOME ? XDG_CONFIG_HOME : join(home, ".config");
  return join(base, name);
}

/** What `skills.json` in the CLI's config folder holds: the version and global install a sync ran for, and the paths it wrote with each copy's content hash. */
export interface SkillsRecord {
  version: string;
  packageDir: string;
  skills: Record<string, { copy: string; links: string[]; hash: string }>;
}

const SkillsRecordSchema: z.ZodType<SkillsRecord> = z.object({
  version: z.string(),
  packageDir: z.string(),
  skills: z.record(
    z.string(),
    z.object({ copy: z.string(), links: z.array(z.string()), hash: z.string() }),
  ),
});

export const skillsRecordPath = (configDir: string): string => join(configDir, "skills.json");

export class InvalidSkillsRecord extends Error {
  constructor(path: string, reason: string) {
    super(`${path} is not a skills record: ${reason}`);
  }
}

const parseJson = (path: string, text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InvalidSkillsRecord(path, (error as Error).message);
  }
};

/** The record at `path`, or null when there is none; a file that is not a record throws InvalidSkillsRecord. */
export async function readSkillsRecord(path: string): Promise<SkillsRecord | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = SkillsRecordSchema.safeParse(parseJson(path, text));
  if (!parsed.success) throw new InvalidSkillsRecord(path, z.prettifyError(parsed.error));
  return parsed.data;
}

const realOrNull = async (path: string): Promise<string | null> => {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

/** The root help line naming Skills a sync left at another version than the global install at `packageDir`, the unreadable record when it cannot read it, or "". */
export async function staleSkillsLine(
  cli: { readonly name: string; readonly version: string; readonly packageDir: string | null },
  env: { readonly XDG_CONFIG_HOME?: string | undefined },
  home: string,
): Promise<string> {
  if (cli.packageDir === null) return "";
  const path = skillsRecordPath(configDirOf(cli.name, env, home));
  let record: SkillsRecord | null;
  try {
    record = await readSkillsRecord(path);
  } catch {
    return `Skills record at ${path} is invalid; run ${cli.name} setup`;
  }
  if (record === null || record.version === cli.version) return "";
  const recorded = await realOrNull(record.packageDir);
  if (recorded === null || recorded !== (await realOrNull(cli.packageDir))) return "";
  return `Skills from v${record.version}; run ${cli.name} update`;
}
