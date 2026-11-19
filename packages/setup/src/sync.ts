import { z } from "zod";
import { skillConflict } from "./errors.ts";
import {
  EMPTY_RECORD,
  type RecordedLink,
  type RecordedSkill,
  type SkillsRecord,
  writeRecord,
} from "./record.ts";
import {
  assertShipped,
  type Claim,
  clearStaged,
  discardAside,
  placeCopy,
  placeLink,
  removeOwned,
  type SkillPlace,
  standingAt,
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
  readonly overwritten: readonly string[];
}

export const SkillChanges: z.ZodType<SkillChanges> = z.object({
  add: z.array(SkillPlaceSchema).describe("Skills declared and not recorded, installed"),
  replace: z.array(SkillPlaceSchema).describe("Skills declared and recorded, copied again"),
  remove: z
    .array(z.object({ name: z.string(), paths: z.array(z.string()) }))
    .describe("Recorded links and copies no declared Skill uses, deleted"),
  kept: z
    .array(z.string())
    .describe(
      "Recorded copies of dropped Skills changed since they were written, and links pointed elsewhere, left",
    ),
  overwritten: z
    .array(z.string())
    .describe("Recorded copies of declared Skills changed since they were written, replaced"),
});

export const NO_SKILL_CHANGES: SkillChanges = {
  add: [],
  replace: [],
  remove: [],
  kept: [],
  overwritten: [],
};

const claimOfLink = (copy: string, { hash }: RecordedLink): Claim =>
  hash === null ? { kind: "link", copy } : { kind: "linkCopy", hash };

const claimsOf = (record: SkillsRecord | null): ReadonlyMap<string, Claim> =>
  new Map(
    Object.values(record?.skills ?? {}).flatMap(({ copy, hash, links }) => [
      [copy, { kind: "copy", hash }] as const,
      ...links.map((link) => [link.path, claimOfLink(copy, link)] as const),
    ]),
  );

/** A Skill's recorded paths, links first, so its copy goes last. */
const pathsOf = ({ copy, links }: RecordedSkill): string[] => [
  ...links.map(({ path }) => path),
  copy,
];

/** The declared paths holding a recorded copy changed since it was written; it fails as SKILL_CONFLICT on one the record does not own. */
const overwrittenOf = async (
  declared: readonly SkillPlace[],
  claims: ReadonlyMap<string, Claim>,
  cliName: string,
): Promise<string[]> => {
  const overwritten: string[] = [];
  for (const path of declared.flatMap(({ copy, links }) => [copy, ...links])) {
    const standing = await standingAt(path, claims.get(path));
    if (standing === "theirs") throw skillConflict(path, cliName);
    if (standing === "changed") overwritten.push(path);
  }
  return overwritten;
};

type Disposal = "remove" | "keep" | "gone";

const disposalOf = async (path: string, claim: Claim): Promise<Disposal> => {
  const standing = await standingAt(path, claim);
  if (standing === null) return "gone";
  return standing === "ours" ? "remove" : "keep";
};

/** What syncing `declared` against `record` changes; it fails as SKILL_CONFLICT on a path in the way that the record does not own, and lists a recorded copy changed since it was written as overwritten. */
export async function planSync(
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  cliName: string,
): Promise<SkillChanges> {
  const claims = claimsOf(record);
  const overwritten = await overwrittenOf(declared, claims, cliName);
  const recorded = record?.skills ?? {};
  const used = new Set(declared.flatMap(({ copy, links }) => [copy, ...links]));
  const remove: SkillRemoval[] = [];
  const kept: string[] = [];
  for (const [name, entry] of Object.entries(recorded)) {
    const unused = pathsOf(entry).filter((path) => !used.has(path));
    const disposals: (readonly [string, Disposal])[] = [];
    for (const path of unused) {
      const claim = claims.get(path);
      if (claim !== undefined) disposals.push([path, await disposalOf(path, claim)]);
    }
    const paths = disposals.filter(([, kind]) => kind === "remove").map(([path]) => path);
    if (paths.length > 0) remove.push({ name, paths });
    kept.push(...disposals.filter(([, kind]) => kind === "keep").map(([path]) => path));
  }
  const isRecorded = ({ name }: SkillPlace) => Object.hasOwn(recorded, name);
  return {
    add: declared.filter((skill) => !isRecorded(skill)),
    replace: declared.filter(isRecorded),
    remove,
    kept,
    overwritten,
  };
}

const withoutPath = (record: SkillsRecord, path: string): SkillsRecord => ({
  ...record,
  skills: Object.fromEntries(
    Object.entries(record.skills).flatMap(([name, entry]) =>
      entry.copy === path
        ? []
        : [[name, { ...entry, links: entry.links.filter((link) => link.path !== path) }]],
    ),
  ),
});

const withCopy = (record: SkillsRecord, name: string, copy: string, hash: string): SkillsRecord => {
  const earlier = record.skills[name];
  const links = earlier?.copy === copy ? earlier.links : [];
  return { ...record, skills: { ...record.skills, [name]: { copy, hash, links } } };
};

const withLink = (record: SkillsRecord, name: string, link: RecordedLink): SkillsRecord => {
  const entry = record.skills[name];
  if (entry === undefined) throw new Error(`A link for "${name}" was placed before its copy.`);
  const links = [...entry.links.filter(({ path }) => path !== link.path), link];
  return { ...record, skills: { ...record.skills, [name]: { ...entry, links } } };
};

/** The record without claims on paths no declared Skill uses, which the sync has removed, kept aside or found gone. */
const declaredOnly = (record: SkillsRecord, declared: readonly SkillPlace[]): SkillsRecord => ({
  ...record,
  skills: Object.fromEntries(
    declared.flatMap(({ name, links }) => {
      const entry = record.skills[name];
      if (entry === undefined) return [];
      return [[name, { ...entry, links: entry.links.filter(({ path }) => links.includes(path)) }]];
    }),
  ),
});

export interface Installed {
  readonly version: string;
  /** The installed package's docs folder, absolute, or null when it declares none. */
  readonly docs: string | null;
}

/** Applies `changes`, writing the record after each step so it claims exactly the paths written; the first write clears `version`, and the last sets it once every step is done. */
export async function applySync(
  changes: SkillChanges,
  record: SkillsRecord | null,
  recordPath: string,
  { version, docs }: Installed,
  { cliName, log }: { readonly cliName: string; readonly log: (message: string) => void },
): Promise<SkillChanges> {
  const declared = [...changes.add, ...changes.replace];
  await assertShipped(declared);
  const claims = claimsOf(record);
  const touched = [
    ...changes.remove.flatMap(({ paths }) => paths),
    ...declared.flatMap(({ copy, links }) => [copy, ...links]),
  ];
  for (const path of touched) await clearStaged(path);
  let current: SkillsRecord = {
    ...changes.kept.reduce(withoutPath, record ?? EMPTY_RECORD),
    version: null,
  };
  const step = async (next: SkillsRecord): Promise<void> => {
    current = next;
    await writeRecord(recordPath, current);
  };
  await step(current);
  const kept = [...changes.kept];
  for (const path of changes.remove.flatMap(({ paths }) => paths)) {
    const claim = claims.get(path);
    if (claim === undefined) continue;
    if ((await removeOwned(path, claim, log)) === "kept") kept.push(path);
    await step(withoutPath(current, path));
  }
  const overwritten: string[] = [];
  for (const skill of declared) {
    const copy = await placeCopy(skill, docs, claims.get(skill.copy), cliName);
    await step(withCopy(current, skill.name, skill.copy, copy.hash));
    await discardAside(copy.aside, log);
    if (copy.overwrote) overwritten.push(skill.copy);
    for (const path of skill.links) {
      const placed = await placeLink(skill.copy, path, claims.get(path), cliName);
      await step(withLink(current, skill.name, placed.link));
      await discardAside(placed.aside, log);
      if (placed.overwrote) overwritten.push(path);
    }
  }
  await step({ ...declaredOnly(current, declared), version });
  return { ...changes, kept, overwritten };
}
