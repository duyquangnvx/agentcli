import type { Stats } from "node:fs";
import { lstat, mkdir, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import { parseDocument, YAMLError } from "yaml";
import { z } from "zod";

import { deniedAsWriteDenied, isNothingThere, skillConflict } from "./errors.ts";
import { type Claim, hashOf, linksTo, type SkillPlace } from "./skills.ts";

const SKILL_FILE = "SKILL.md";
const FENCE = "---";
const BOM = "\uFEFF";

const Frontmatter = z.object({ name: z.string() });

const frontmatterNameOf = (text: string): string | null => {
  const lines = (text.startsWith(BOM) ? text.slice(BOM.length) : text).split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE);
  if (end === -1) return null;
  const document = parseDocument(lines.slice(1, end).join("\n"));
  if (document.errors.length > 0 || document.warnings.length > 0) return null;
  let yaml: unknown;
  try {
    yaml = document.toJS();
  } catch (error) {
    if (error instanceof YAMLError) return null;
    throw error;
  }
  const frontmatter = Frontmatter.safeParse(yaml);
  return frontmatter.success ? frontmatter.data.name : null;
};

export const lstatOrNull = async (path: string): Promise<Stats | null> => {
  try {
    return await lstat(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const bytesOrNull = async (path: string): Promise<Buffer | null> => {
  if (!((await lstatOrNull(path))?.isFile() ?? false)) return null;
  return readFile(path);
};

const linkClaim = async (
  link: string,
  copy: string,
  skillBytes: Buffer,
): Promise<Claim | "none" | null> => {
  const stats = await lstatOrNull(link);
  if (stats === null) return "none";
  if (stats.isSymbolicLink()) return (await linksTo(link, copy)) ? { kind: "link", copy } : null;
  if (!stats.isDirectory()) return null;
  const theirs = await bytesOrNull(join(link, SKILL_FILE));
  return theirs?.equals(skillBytes) ? { kind: "linkCopy", hash: await hashOf(link), copy } : null;
};

export type Adoption =
  | {
      readonly kind: "same";
      readonly hash: string;
      readonly claims: ReadonlyMap<string, Claim>;
    }
  | { readonly kind: "other"; readonly path: string }
  | { readonly kind: "nothing" };

const adoptionAt = async ({ name, copy, links }: SkillPlace): Promise<Adoption> => {
  const stats = await lstatOrNull(copy);
  if (stats === null) return { kind: "nothing" };
  const other = { kind: "other", path: copy } as const;
  if (!stats.isDirectory()) return other;
  const skillBytes = await bytesOrNull(join(copy, SKILL_FILE));
  if (skillBytes === null || frontmatterNameOf(skillBytes.toString("utf8")) !== name) return other;
  const claims = new Map<string, Claim>();
  for (const link of links) {
    const claim = await linkClaim(link, copy, skillBytes);
    if (claim === null) return { kind: "other", path: link };
    if (claim !== "none") claims.set(link, claim);
  }
  return { kind: "same", hash: await hashOf(copy), claims };
};

export const adoptionOf = (place: SkillPlace): Promise<Adoption> =>
  deniedAsWriteDenied(place.copy, () => adoptionAt(place));

const BACKUP_FOLDER = "skills-backup";

export const backupRootIn = (configDir: string): string => join(configDir, BACKUP_FOLDER);

const HASH_IN_NAME = 12;

export const backupPathOf = (backupRoot: string, name: string, hash: string): string =>
  join(backupRoot, `${name}-${hash.slice(0, HASH_IN_NAME)}`);

export const assertBackupFree = (backup: string, cliName: string): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    const root = await lstatOrNull(dirname(backup));
    if (root !== null && !root.isDirectory()) throw skillConflict(dirname(backup), cliName);
    if ((await lstatOrNull(backup)) !== null) throw skillConflict(backup, cliName);
  });

export const moveToBackup = (copy: string, backup: string, cliName: string): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    await assertBackupFree(backup, cliName);
    await mkdir(dirname(backup), { recursive: true });
    await rename(copy, backup);
  });
