import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type CliInfo, configDir } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { deniedAsWriteDenied, recordInvalid } from "./errors.ts";
import { parseJson } from "./json.ts";

export interface RecordedSkill {
  readonly copy: string;
  readonly links: readonly string[];
  readonly hash: string;
}

export interface SkillsRecord {
  readonly version: string;
  readonly skills: Readonly<Record<string, RecordedSkill>>;
}

const RecordedSkillSchema: z.ZodType<RecordedSkill> = z.object({
  copy: z.string().min(1),
  links: z.array(z.string().min(1)),
  hash: z.string().min(1),
});

const SkillsRecordSchema: z.ZodType<SkillsRecord> = z.object({
  version: z.string().min(1),
  skills: z.record(z.string(), RecordedSkillSchema),
});

const RECORD_FILE = "skills.json";

export const recordPathOf = (
  cli: Pick<CliInfo, "name">,
  env: { readonly XDG_CONFIG_HOME?: string | undefined },
  home: string,
): string =>
  join(
    configDir(cli, { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME || join(home, ".config") }),
    RECORD_FILE,
  );

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const textOf = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
};

/** The record at `path`, or null when there is none. */
export async function readRecord(path: string, cliName: string): Promise<SkillsRecord | null> {
  const text = await deniedAsWriteDenied(path, () => textOf(path));
  if (text === null) return null;
  const json = parseJson(text);
  if (json === undefined) throw recordInvalid(path, cliName, "it is not JSON.");
  const parsed = SkillsRecordSchema.safeParse(json);
  if (!parsed.success) throw recordInvalid(path, cliName, z.prettifyError(parsed.error));
  return parsed.data;
}

export async function writeRecord(path: string, record: SkillsRecord): Promise<void> {
  await deniedAsWriteDenied(path, async () => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  });
}
