import { rm } from "node:fs/promises";
import { z } from "zod";
import { deniedAsWriteDenied, skillConflict } from "./errors.ts";
import { type RecordedSkill, type SkillsRecord, writeRecord } from "./record.ts";
import {
  assertShipped,
  exists,
  hashOf,
  isUnchanged,
  placeSkill,
  type SkillPlace,
} from "./skills.ts";

const SkillPlaceSchema = z.object({
  name: z.string().describe("The Skill's name, its folder's base name"),
  from: z.string().describe("The Skill folder in the installed package"),
  copy: z.string().describe("Where the Skill is copied"),
  links: z.array(z.string()).describe("Where the copy is linked"),
});

export interface SkillRemoval {
  readonly name: string;
  readonly paths: readonly string[];
}

export interface SkillChanges {
  readonly add: readonly SkillPlace[];
  readonly replace: readonly SkillPlace[];
  readonly remove: readonly SkillRemoval[];
  readonly kept: readonly string[];
}

export const SkillChanges: z.ZodType<SkillChanges> = z.object({
  add: z.array(SkillPlaceSchema).describe("Skills declared and not recorded, installed"),
  replace: z.array(SkillPlaceSchema).describe("Skills declared and recorded, copied again"),
  remove: z
    .array(z.object({ name: z.string(), paths: z.array(z.string()) }))
    .describe("Recorded copies and links no declared Skill uses, deleted"),
  kept: z
    .array(z.string())
    .describe("Recorded copies changed since they were written, and links pointed elsewhere, left"),
});

export const NO_SKILL_CHANGES: SkillChanges = { add: [], replace: [], remove: [], kept: [] };

const ownersOf = (record: SkillsRecord | null): Map<string, RecordedSkill> =>
  new Map(
    Object.values(record?.skills ?? {}).flatMap((entry) =>
      [entry.copy, ...entry.links].map((path) => [path, entry] as const),
    ),
  );

const isOurs = async (path: string, entry: RecordedSkill | undefined): Promise<boolean> => {
  if (!(await exists(path))) return true;
  if (entry === undefined) return false;
  return path === entry.copy || (await isUnchanged(path, entry));
};

const assertNoConflict = async (
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  cliName: string,
): Promise<void> => {
  const owners = ownersOf(record);
  for (const path of declared.flatMap(({ copy, links }) => [copy, ...links])) {
    if (!(await deniedAsWriteDenied(path, () => isOurs(path, owners.get(path))))) {
      throw skillConflict(path, cliName);
    }
  }
};

interface Disposal {
  readonly path: string;
  readonly kind: "remove" | "keep" | "gone";
}

const disposalOf = async (path: string, entry: RecordedSkill): Promise<Disposal> =>
  deniedAsWriteDenied(path, async () => {
    if (!(await exists(path))) return { path, kind: "gone" };
    return { path, kind: (await isUnchanged(path, entry)) ? "remove" : "keep" };
  });

/** What syncing `declared` against `record` changes; it fails as SKILL_CONFLICT on a path the record does not own. */
export async function planSync(
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  cliName: string,
): Promise<SkillChanges> {
  await assertNoConflict(declared, record, cliName);
  const recorded = record?.skills ?? {};
  const used = new Set(declared.flatMap(({ copy, links }) => [copy, ...links]));
  const remove: SkillRemoval[] = [];
  const kept: string[] = [];
  for (const [name, entry] of Object.entries(recorded)) {
    const unused = [entry.copy, ...entry.links].filter((path) => !used.has(path));
    const disposals = await Promise.all(unused.map((path) => disposalOf(path, entry)));
    const paths = disposals.filter(({ kind }) => kind === "remove").map(({ path }) => path);
    if (paths.length > 0) remove.push({ name, paths });
    kept.push(...disposals.filter(({ kind }) => kind === "keep").map(({ path }) => path));
  }
  const isRecorded = ({ name }: SkillPlace) => Object.hasOwn(recorded, name);
  return {
    add: declared.filter((skill) => !isRecorded(skill)),
    replace: declared.filter(isRecorded),
    remove,
    kept,
  };
}

const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

const hashOfCopy = (copy: string): Promise<string> => deniedAsWriteDenied(copy, () => hashOf(copy));

/** `record` with every path `declared` may write, so a sync failing midway leaves none unrecorded. */
const intentOf = async (
  record: SkillsRecord | null,
  declared: readonly SkillPlace[],
  version: string,
): Promise<SkillsRecord> => {
  const entries: [string, RecordedSkill][] = [];
  for (const { name, from, copy, links } of declared) {
    const earlier = record?.skills[name];
    const hash = earlier?.hash ?? (await deniedAsWriteDenied(from, () => hashOf(from)));
    entries.push([name, { copy, links: union(earlier?.links ?? [], links), hash }]);
  }
  return {
    version: record?.version ?? version,
    skills: { ...record?.skills, ...Object.fromEntries(entries) },
  };
};

/** Applies `changes` and records in `recordPath` the version and every copy and link written. */
export async function applySync(
  changes: SkillChanges,
  record: SkillsRecord | null,
  recordPath: string,
  version: string,
): Promise<SkillChanges> {
  const declared = [...changes.add, ...changes.replace];
  await assertShipped(declared);
  await writeRecord(recordPath, await intentOf(record, declared, version));
  for (const path of changes.remove.flatMap(({ paths }) => paths)) {
    await deniedAsWriteDenied(path, () => rm(path, { recursive: true, force: true }));
  }
  const entries: [string, RecordedSkill][] = [];
  for (const skill of declared) {
    await placeSkill(skill);
    entries.push([
      skill.name,
      { copy: skill.copy, links: [...skill.links], hash: await hashOfCopy(skill.copy) },
    ]);
  }
  await writeRecord(recordPath, { version, skills: Object.fromEntries(entries) });
  return changes;
}
