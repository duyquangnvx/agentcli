import { cp, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { deniedAsWriteDenied, isNothingThere } from "./errors.ts";
import { type Claim, hashOf, linksTo, type SkillPlace } from "./skills.ts";

const SKILL_FILE = "SKILL.md";
const FENCE = "---";
const BOM = "\uFEFF";
const NAME_KEY = "name:";
const QUOTES = new Set(['"', "'"]);

const unquoted = (value: string): string => {
  const first = value.at(0);
  if (first !== undefined && QUOTES.has(first) && value.length > 1 && value.endsWith(first)) {
    return value.slice(1, -1);
  }
  const comment = value.search(/\s#/);
  return (comment === -1 ? value : value.slice(0, comment)).trimEnd();
};

const frontmatterNameOf = (text: string): string | null => {
  const lines = (text.startsWith(BOM) ? text.slice(BOM.length) : text).split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE);
  if (end === -1) return null;
  const names = lines
    .slice(1, end)
    .filter((line) => line.startsWith(NAME_KEY))
    .map((line) => unquoted(line.slice(NAME_KEY.length).trim()));
  return names.length === 1 ? (names[0] ?? null) : null;
};

const textOrNull = async (path: string): Promise<string | null> => {
  try {
    if (!(await lstat(path)).isFile()) return null;
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const lstatOrNull = async (path: string) => {
  try {
    return await lstat(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const linkClaim = async (
  link: string,
  copy: string,
  skillText: string,
): Promise<Claim | "none" | null> => {
  const stats = await lstatOrNull(link);
  if (stats === null) return "none";
  if (stats.isSymbolicLink()) return (await linksTo(link, copy)) ? { kind: "link", copy } : null;
  if (!stats.isDirectory()) return null;
  return (await textOrNull(join(link, SKILL_FILE))) === skillText
    ? { kind: "linkCopy", hash: await hashOf(link) }
    : null;
};

type Adoption =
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
  const skillText = stats.isDirectory() ? await textOrNull(join(copy, SKILL_FILE)) : null;
  if (skillText === null || frontmatterNameOf(skillText) !== name) {
    return { kind: "other", path: copy };
  }
  const hash = await hashOf(copy);
  const claims = new Map<string, Claim>([[copy, { kind: "copy", hash }]]);
  for (const link of links) {
    const claim = await linkClaim(link, copy, skillText);
    if (claim === null) return { kind: "other", path: link };
    if (claim !== "none") claims.set(link, claim);
  }
  return { kind: "same", hash, claims };
};

export const adoptionOf = (place: SkillPlace): Promise<Adoption> =>
  deniedAsWriteDenied(place.copy, () => adoptionAt(place));

const BACKUP_FOLDER = "skills-backup";

export const backupRootIn = (configDir: string): string => join(configDir, BACKUP_FOLDER);

const HASH_IN_NAME = 12;

export const backupPathOf = (backupRoot: string, name: string, hash: string): string =>
  join(backupRoot, `${name}-${hash.slice(0, HASH_IN_NAME)}`);

export const backUp = (copy: string, backup: string): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    await rm(backup, { recursive: true, force: true });
    await mkdir(dirname(backup), { recursive: true });
    await cp(copy, backup, { recursive: true, verbatimSymlinks: true });
  });
