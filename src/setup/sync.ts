import { lstat, readlink, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { deniedAsWriteDenied } from "./errors.ts";
import type { SkillsRecord } from "./record.ts";
import { exists, hashOf, placeSkill, type SkillPlan } from "./skills.ts";

export interface SkillRemoval {
  name: string;
  /** Recorded copy and link paths the declared Skills no longer use. */
  paths: string[];
}

/** What a sync does: install declared Skills not recorded, replace recorded ones, remove recorded paths no longer declared. */
export interface SkillSync {
  add: SkillPlan[];
  replace: SkillPlan[];
  remove: SkillRemoval[];
}

export interface SyncResult extends SkillSync {
  /** Recorded paths left in place because their content changed since the sync wrote them. */
  kept: string[];
}

export const NO_SYNC: SkillSync = { add: [], replace: [], remove: [] };

export const declaredIn = ({ add, replace }: SkillSync): SkillPlan[] => [...add, ...replace];

export function planSync(declared: readonly SkillPlan[], record: SkillsRecord | null): SkillSync {
  const recorded = record?.skills ?? {};
  const used = new Set(declared.flatMap(({ copy, links }) => [copy, ...links]));
  return {
    add: declared.filter(({ name }) => !Object.hasOwn(recorded, name)),
    replace: declared.filter(({ name }) => Object.hasOwn(recorded, name)),
    remove: Object.entries(recorded)
      .map(([name, { copy, links }]) => ({
        name,
        paths: [copy, ...links].filter((path) => !used.has(path)),
      }))
      .filter(({ paths }) => paths.length > 0),
  };
}

const pointsAt = async (link: string, copy: string): Promise<boolean> =>
  (await lstat(link)).isSymbolicLink() && resolve(dirname(link), await readlink(link)) === copy;

/** A recorded path is ours to delete while a copy holds what was written, and a link still points at its copy. */
const isUnchanged = async (
  path: string,
  { copy, hash }: { copy: string; hash: string },
): Promise<boolean> => {
  if (path !== copy && (await pointsAt(path, copy))) return true;
  const stats = await lstat(path);
  return stats.isDirectory() && (await hashOf(path)) === hash;
};

const removeRecorded = async (
  removals: readonly SkillRemoval[],
  record: SkillsRecord | null,
): Promise<string[]> => {
  const kept: string[] = [];
  for (const { name, paths } of removals) {
    const entry = record?.skills[name];
    if (!entry) continue;
    for (const path of paths) {
      await deniedAsWriteDenied(async () => {
        if (!(await exists(path))) return;
        if (await isUnchanged(path, entry)) await rm(path, { recursive: true, force: true });
        else kept.push(path);
      }, path);
    }
  }
  return kept;
};

export async function runSync(
  sync: SkillSync,
  record: SkillsRecord | null,
  docs: string | null,
): Promise<SyncResult> {
  const kept = await removeRecorded(sync.remove, record);
  for (const skill of declaredIn(sync)) await placeSkill(skill, docs);
  return { ...sync, kept };
}

export async function recordOf(
  version: string,
  packageDir: string,
  skills: readonly SkillPlan[],
): Promise<SkillsRecord> {
  const entries: [string, SkillsRecord["skills"][string]][] = [];
  for (const { name, copy, links } of skills) {
    entries.push([
      name,
      { copy, links, hash: await deniedAsWriteDenied(() => hashOf(copy), copy) },
    ]);
  }
  return { version, packageDir, skills: Object.fromEntries(entries) };
}
