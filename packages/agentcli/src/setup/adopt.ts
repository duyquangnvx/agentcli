import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { deniedAsWriteDenied, errnoOf, isNothingThere, skillConflict } from "./errors.ts";
import { type Claim, hashOf, linksTo, type SkillPlace } from "./skills.ts";

const SKILL_FILE = "SKILL.md";
const FENCE = "---";
const BOM = "﻿";
const NAME_KEY = "name:";
const NAME_LINE = /^name:[ ]+(?:([a-z0-9-]+)|"([a-z0-9-]+)"|'([a-z0-9-]+)')(?:[ ]+#.*)?[ ]*$/;
const TOP_KEY = /^[A-Za-z0-9_-]+:(?:[ ]+(.*))?$/;
const CLOSERS: Readonly<Record<string, string>> = { '"': '"', "'": "'", "[": "]", "{": "}" };

const isBlank = (line: string): boolean => line.trim() === "";

const opensUnclosed = (value: string): boolean => {
  const closer = CLOSERS[value.charAt(0)];
  return closer !== undefined && (value.length < 2 || !value.trimEnd().endsWith(closer));
};

const nameIn = (lines: readonly string[]): string | null => {
  let name: string | null = null;
  let inName = false;
  for (const line of lines) {
    if (isBlank(line) || line.startsWith("#")) continue;
    if (line.startsWith(" ")) {
      if (inName) return null;
      continue;
    }
    const key = TOP_KEY.exec(line);
    if (key === null) return null;
    inName = line.startsWith(NAME_KEY);
    if (inName) {
      const value = NAME_LINE.exec(line);
      if (name !== null || value === null) return null;
      name = value[1] ?? value[2] ?? value[3] ?? null;
    } else if (opensUnclosed(key[1] ?? "")) {
      return null;
    }
  }
  return name;
};

const frontmatterNameOf = (text: string): string | null => {
  const lines = (text.startsWith(BOM) ? text.slice(BOM.length) : text).split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE);
  return end === -1 ? null : nameIn(lines.slice(1, end));
};

const lstatOrNull = async (path: string): Promise<Stats | null> => {
  try {
    return await lstat(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const bytesOrNull = async (path: string): Promise<Buffer | null> => {
  if (!((await lstatOrNull(path))?.isFile() ?? false)) return null;
  try {
    return await readFile(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const holdsOnlyFilesFoldersAndLinks = async (dir: string): Promise<boolean> => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!(await holdsOnlyFilesFoldersAndLinks(join(dir, entry.name)))) return false;
    } else if (!entry.isFile() && !entry.isSymbolicLink()) {
      return false;
    }
  }
  return true;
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
  return theirs?.equals(skillBytes) ? { kind: "linkCopy", hash: await hashOf(link) } : null;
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
  const other = { kind: "other", path: copy } as const;
  if (!stats.isDirectory()) return other;
  const skillBytes = await bytesOrNull(join(copy, SKILL_FILE));
  if (skillBytes === null || frontmatterNameOf(skillBytes.toString("utf8")) !== name) return other;
  if (!(await holdsOnlyFilesFoldersAndLinks(copy))) return other;
  const hash = await hashOf(copy);
  const claims = new Map<string, Claim>([[copy, { kind: "adopted", hash }]]);
  for (const link of links) {
    const claim = await linkClaim(link, copy, skillBytes);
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

const assertBackupRoot = async (root: string, cliName: string): Promise<void> => {
  const stats = await lstatOrNull(root);
  if (stats !== null && (stats.isSymbolicLink() || !stats.isDirectory())) {
    throw skillConflict(root, cliName);
  }
};

type BackupStanding = "missing" | "made";

const backupStanding = async (
  backup: string,
  hash: string,
  cliName: string,
): Promise<BackupStanding> => {
  await assertBackupRoot(dirname(backup), cliName);
  const stats = await lstatOrNull(backup);
  if (stats === null) return "missing";
  if (stats.isDirectory() && (await hashOf(backup)) === hash) return "made";
  throw skillConflict(backup, cliName);
};

export const assertBackupFree = (backup: string, hash: string, cliName: string): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    await backupStanding(backup, hash, cliName);
  });

const makeRealFolder = async (folder: string, cliName: string): Promise<void> => {
  await mkdir(dirname(folder), { recursive: true });
  try {
    await mkdir(folder);
  } catch (error) {
    if (errnoOf(error) !== "EEXIST") throw error;
  }
  await assertBackupRoot(folder, cliName);
};

const TAKEN = new Set(["EEXIST", "ENOTEMPTY"]);

export const backUp = (
  copy: string,
  backup: string,
  hash: string,
  cliName: string,
): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    if ((await backupStanding(backup, hash, cliName)) === "made") return;
    await makeRealFolder(dirname(backup), cliName);
    const staged = join(dirname(backup), `.${basename(backup)}-new-${randomUUID()}`);
    try {
      await cp(copy, staged, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
      if ((await hashOf(staged)) !== hash) throw skillConflict(copy, cliName);
      await rename(staged, backup);
    } catch (error) {
      if (TAKEN.has(errnoOf(error) ?? "")) throw skillConflict(backup, cliName);
      throw error;
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  });
