import { cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Document, Scalar } from "yaml";

import { errnoOf } from "../internal/guards.ts";
import { deniedAsWriteDenied, skillConflict } from "./errors.ts";
import { type Claim, clearStaged, hashOf, linksTo, type SkillPlace, siblingOf } from "./skills.ts";
import { isRegularFile, presentAt } from "./what-is-at.ts";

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

type Yaml = typeof import("yaml");

const isStringKey = (yaml: Yaml, node: unknown): node is Scalar<string> =>
  yaml.isScalar(node) && node.tag === undefined && typeof node.value === "string";

const resolves = (yaml: Yaml, document: Document): boolean => {
  try {
    document.toJS();
    return true;
  } catch (error) {
    if (error instanceof ReferenceError || error instanceof yaml.YAMLError) return false;
    throw error;
  }
};

const nameInYaml = async (source: string): Promise<string | null> => {
  const yaml = await import("yaml");
  const document = yaml.parseDocument(source);
  if (document.errors.length > 0 || document.warnings.length > 0) return null;
  if (!resolves(yaml, document)) return null;
  const top = document.contents;
  if (!yaml.isMap(top) || !top.items.every(({ key }) => isStringKey(yaml, key))) return null;
  const names = top.items.filter(({ key }) => isStringKey(yaml, key) && key.value === NAME_KEY);
  const value = names.length === 1 ? names[0]?.value : undefined;
  return yaml.isScalar(value) && typeof value.value === "string" ? value.value : null;
};

const frontmatterNameOf = async (bytes: Buffer): Promise<string | null> => {
  const text = textOf(bytes);
  if (text === null) return null;
  const lines = (text.startsWith(BOM) ? text.slice(BOM.length) : text).split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE);
  return end === -1 ? null : nameInYaml(lines.slice(1, end).join("\n"));
};

const bytesOrNull = async (path: string): Promise<Buffer | null> =>
  isRegularFile(presentAt(path)) ? readFile(path) : null;

const linkClaim = async (
  link: string,
  copy: string,
  skillBytes: Buffer,
): Promise<Claim | "none" | null> => {
  const present = presentAt(link);
  if (present === null) return "none";
  if (present.kind === "link") return (await linksTo(link, copy)) ? { kind: "link", copy } : null;
  if (present.kind !== "folder") return null;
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
  const present = presentAt(copy);
  if (present === null) return { kind: "nothing" };
  const other = { kind: "other", path: copy } as const;
  if (present.kind !== "folder") return other;
  const skillBytes = await bytesOrNull(join(copy, SKILL_FILE));
  if (skillBytes === null || (await frontmatterNameOf(skillBytes)) !== name) return other;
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
    const present = presentAt(root);
    if (present !== null && present.kind !== "folder") throw skillConflict(root, cliName);
  });

export const assertBackupFree = async (backup: string, cliName: string): Promise<void> => {
  await assertBackupFolders(backup, cliName);
  if (presentAt(backup) !== null) throw skillConflict(backup, cliName);
};

const PRESERVING = {
  recursive: true,
  verbatimSymlinks: true,
  preserveTimestamps: true,
  errorOnExist: true,
  force: false,
} as const;

const moveByCopy = async (from: string, to: string): Promise<void> => {
  await clearStaged(to);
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
    if (presentAt(to) !== null) throw skillConflict(to, cliName);
    await mkdir(dirname(to), { recursive: true });
    try {
      await rename(from, to);
    } catch (error) {
      if (errnoOf(error) !== "EXDEV") throw error;
      await moveByCopy(from, to);
    }
  });
