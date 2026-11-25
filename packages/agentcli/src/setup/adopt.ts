import type { Stats } from "node:fs";
import { cp, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { type Document, isMap, isScalar, parseDocument, type Scalar, YAMLError } from "yaml";

import { deniedAsWriteDenied, errnoOf, isNothingThere, skillConflict } from "./errors.ts";
import {
  type Claim,
  clearLeftovers,
  hashOf,
  linksTo,
  type SkillPlace,
  siblingOf,
} from "./skills.ts";

const SKILL_FILE = "SKILL.md";
const FENCE = "---";
const BOM = "\uFEFF";
const NAME_KEY = "name";

const utf8 = new TextDecoder("utf-8", { fatal: true });

const textOf = (bytes: Buffer): string | null => {
  try {
    return utf8.decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
};

const isStringKey = (node: unknown): node is Scalar<string> =>
  isScalar(node) && node.tag === undefined && typeof node.value === "string";

const resolves = (document: Document): boolean => {
  try {
    document.toJS();
    return true;
  } catch (error) {
    if (error instanceof ReferenceError || error instanceof YAMLError) return false;
    throw error;
  }
};

const nameInYaml = (yaml: string): string | null => {
  const document = parseDocument(yaml);
  if (document.errors.length > 0 || document.warnings.length > 0) return null;
  if (!resolves(document)) return null;
  const top = document.contents;
  if (!isMap(top) || !top.items.every(({ key }) => isStringKey(key))) return null;
  const names = top.items.filter(({ key }) => isStringKey(key) && key.value === NAME_KEY);
  const value = names.length === 1 ? names[0]?.value : undefined;
  return isScalar(value) && typeof value.value === "string" ? value.value : null;
};

const frontmatterNameOf = (bytes: Buffer): string | null => {
  const text = textOf(bytes);
  if (text === null) return null;
  const lines = (text.startsWith(BOM) ? text.slice(BOM.length) : text).split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE);
  return end === -1 ? null : nameInYaml(lines.slice(1, end).join("\n"));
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
  if (skillBytes === null || frontmatterNameOf(skillBytes) !== name) return other;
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

export const copyBackupIn = (backup: string): string => join(backup, "copy");

export const linkBackupIn = (backup: string, index: number): string =>
  join(backup, "links", String(index));

export const assertBackupFolders = (backup: string, cliName: string): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    const root = dirname(backup);
    const stats = await lstatOrNull(root);
    if (stats !== null && !stats.isDirectory()) throw skillConflict(root, cliName);
  });

export const assertBackupFree = async (backup: string, cliName: string): Promise<void> => {
  await assertBackupFolders(backup, cliName);
  if ((await lstatOrNull(backup)) !== null) throw skillConflict(backup, cliName);
};

const PRESERVING = {
  recursive: true,
  verbatimSymlinks: true,
  preserveTimestamps: true,
  errorOnExist: true,
  force: false,
} as const;

const moveByCopy = async (from: string, to: string): Promise<void> => {
  await clearLeftovers(to);
  const staged = siblingOf(to, "new");
  try {
    await cp(from, staged, PRESERVING);
    await rename(staged, to);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  const aside = siblingOf(from, "old");
  await rename(from, aside);
  await rm(aside, { recursive: true, force: true });
};

export const moveIntoBackup = (
  from: string,
  to: string,
  backup: string,
  cliName: string,
): Promise<void> =>
  deniedAsWriteDenied(to, async () => {
    await assertBackupFolders(backup, cliName);
    if ((await lstatOrNull(to)) !== null) throw skillConflict(to, cliName);
    await mkdir(dirname(to), { recursive: true });
    try {
      await rename(from, to);
    } catch (error) {
      if (errnoOf(error) !== "EXDEV") throw error;
      await moveByCopy(from, to);
    }
  });
