import { rm } from "node:fs/promises";
import { deniedAsWriteDenied } from "./errors.ts";
import type { Package } from "./package.ts";
import { assertNoConflict, type SkillsRecord, writeRecord } from "./record.ts";
import { exists, hashOf, isUnchanged, placeSkill, type SkillPlan, skillPlans } from "./skills.ts";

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

type RecordedSkill = SkillsRecord["skills"][string];

const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

/** Every path `skills` may write, added to `record` before any is written, so a sync failing midway leaves none unrecorded. */
async function intentOf(
  record: SkillsRecord | null,
  skills: readonly SkillPlan[],
  installed: { version: string; dir: string },
): Promise<SkillsRecord> {
  const entries: [string, RecordedSkill][] = [];
  for (const { name, from, copy, links } of skills) {
    const earlier = record?.skills[name];
    entries.push([
      name,
      {
        copy,
        links: union(earlier?.links ?? [], links),
        hash: earlier?.hash ?? (await deniedAsWriteDenied(() => hashOf(from), from)),
      },
    ]);
  }
  return {
    version: record?.version ?? installed.version,
    packageDir: installed.dir,
    skills: { ...record?.skills, ...Object.fromEntries(entries) },
  };
}

const entryOf = async ({ copy, links }: SkillPlan): Promise<RecordedSkill> => ({
  copy,
  links,
  hash: await deniedAsWriteDenied(() => hashOf(copy), copy),
});

async function recordOf(
  version: string,
  packageDir: string,
  skills: readonly SkillPlan[],
): Promise<SkillsRecord> {
  const entries: [string, RecordedSkill][] = [];
  for (const skill of skills) entries.push([skill.name, await entryOf(skill)]);
  return { version, packageDir, skills: Object.fromEntries(entries) };
}

/** Runs `sync` and records in `recordPath` the paths it wrote; skills.json holds every one of them even when the sync fails midway. */
export async function syncSkills(
  sync: SkillSync,
  record: SkillsRecord | null,
  recordPath: string,
  installed: { version: string; dir: string; docs: string | null },
): Promise<SyncResult> {
  const declared = declaredIn(sync);
  let current = await intentOf(record, declared, installed);
  await writeRecord(recordPath, current);
  const kept = await removeRecorded(sync.remove, record);
  for (const skill of declared) {
    await placeSkill(skill, installed.docs);
    const placed = await entryOf(skill);
    const links = union(current.skills[skill.name]?.links ?? [], placed.links);
    current = { ...current, skills: { ...current.skills, [skill.name]: { ...placed, links } } };
    await writeRecord(recordPath, current);
  }
  await writeRecord(recordPath, await recordOf(installed.version, installed.dir, declared));
  return { ...sync, kept };
}

/** Syncs the Skills `installed` declares against `record`, after checking none would overwrite a path the record does not own. */
export async function syncInstalled(
  installed: Package,
  record: SkillsRecord | null,
  recordPath: string,
  { cliName, home, links }: { cliName: string; home: string; links: readonly string[] },
): Promise<SyncResult> {
  const sync = planSync(skillPlans(installed.skills, installed.dir, home, links), record);
  await assertNoConflict(declaredIn(sync), record, cliName);
  return syncSkills(sync, record, recordPath, installed);
}
