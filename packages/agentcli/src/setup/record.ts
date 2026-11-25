import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import { z } from "zod";

import { jsonOrUndefined } from "../internal/json.ts";
import { isBackupPath } from "./adopt.ts";
import { isSkillName } from "./declared.ts";
import { deniedAsWriteDenied, isNothingThere, recordInvalid } from "./errors.ts";
import { isWithin } from "./paths.ts";

export interface RecordedLink {
  readonly path: string;
  readonly hash: string | null;
}

export interface RecordedSkill {
  readonly copy: string;
  readonly hash: string;
  readonly links: readonly RecordedLink[];
  readonly backup?: string | undefined;
}

export interface SkillsRecord {
  readonly version: string | null;
  readonly skills: Readonly<Record<string, RecordedSkill>>;
}

export const EMPTY_RECORD: SkillsRecord = { version: null, skills: {} };

const SHA256_HEX = /^[0-9a-f]{64}$/;
const Hash = z.string().regex(SHA256_HEX, "is not a SHA-256 hex digest");
const AbsolutePath = z.string().refine(isAbsolute, "is not an absolute path");

interface EntryIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

interface RecordRoots {
  readonly copyRoot: string;
  readonly backupRoot: string;
}

const entryIssues = (
  name: string,
  {
    copy,
    links,
    backup,
  }: {
    readonly copy: string;
    readonly links: readonly { readonly path: string }[];
    readonly backup?: string | undefined;
  },
  { copyRoot, backupRoot }: RecordRoots,
): EntryIssue[] => [
  ...(backup === undefined || isBackupPath(backup, backupRoot)
    ? []
    : [{ path: ["backup"], message: `is not inside ${backupRoot}` }]),
  ...(isSkillName(name) ? [] : [{ path: [], message: "is not a Skill name" }]),
  ...(copy === join(copyRoot, name)
    ? []
    : [{ path: ["copy"], message: `is not ${join(copyRoot, name)}` }]),
  ...links.flatMap(({ path }, i) =>
    basename(path) === name && !isWithin(path, copyRoot)
      ? []
      : [
          {
            path: ["links", i, "path"],
            message: `is not an entry named ${name} outside ${copyRoot}`,
          },
        ],
  ),
];

const recordSchemaFor = (roots: RecordRoots): z.ZodType<SkillsRecord> =>
  z
    .object({
      version: z.string().min(1).nullable(),
      skills: z.record(
        z.string(),
        z.object({
          copy: AbsolutePath,
          hash: Hash,
          links: z.array(z.object({ path: AbsolutePath, hash: Hash.nullable() })),
          backup: AbsolutePath.optional(),
        }),
      ),
    })
    .superRefine(({ skills }, ctx) => {
      for (const [name, entry] of Object.entries(skills)) {
        for (const { path, message } of entryIssues(name, entry, roots)) {
          ctx.addIssue({ code: "custom", path: ["skills", name, ...path], message });
        }
      }
    });

const RECORD_FILE = "skills.json";

export const recordPathIn = (configDir: string): string => join(configDir, RECORD_FILE);

const textOf = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

export async function readRecord(
  path: string,
  cliName: string,
  roots: RecordRoots,
): Promise<SkillsRecord | null> {
  const text = await deniedAsWriteDenied(path, () => textOf(path));
  if (text === null) return null;
  const json = jsonOrUndefined(text);
  if (json === undefined) throw recordInvalid(path, cliName, "it is not JSON.");
  const record = recordSchemaFor(roots).safeParse(json);
  if (!record.success) throw recordInvalid(path, cliName, z.prettifyError(record.error));
  return record.data;
}

export async function writeRecord(path: string, record: SkillsRecord): Promise<void> {
  await deniedAsWriteDenied(path, async () => {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  });
}
