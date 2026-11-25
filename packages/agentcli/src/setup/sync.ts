import { dirname } from "node:path";

import { z } from "zod";

import { adoptionOf, assertBackupFree, backUp, backupPathOf } from "./adopt.ts";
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
  type Swap,
  standingAt,
  undoSwap,
} from "./skills.ts";

const SkillPlaceSchema = z.object({
  name: z.string().describe("The Skill's name, its folder's base name"),
  from: z.string().describe("The Skill folder in the installed package"),
  copy: z.string().describe("Where the Skill is copied"),
  links: z.array(z.string()).describe("Where the copy is linked"),
});

const AdoptedPlaceSchema = SkillPlaceSchema.extend({
  backup: z.string().describe("Where the old copy is kept, inside the CLI's config folder"),
});

interface AdoptedPlace extends SkillPlace {
  readonly backup: string;
}

interface SkillRemoval {
  readonly name: string;
  readonly paths: readonly string[];
}

export interface SkillChanges {
  readonly add: readonly SkillPlace[];
  readonly adopt: readonly AdoptedPlace[];
  readonly replace: readonly SkillPlace[];
  readonly remove: readonly SkillRemoval[];
  readonly kept: readonly string[];
  readonly overwritten: readonly string[];
}

export const SkillChanges: z.ZodType<SkillChanges> = z.object({
  add: z.array(SkillPlaceSchema).describe("Skills declared and not recorded, installed"),
  adopt: z
    .array(AdoptedPlaceSchema)
    .describe(
      "Skills declared and not recorded but installed as the same Skill, recorded and copied again",
    ),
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
  adopt: [],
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

const pathsOf = ({ copy, links }: RecordedSkill): string[] => [
  ...links.map(({ path }) => path),
  copy,
];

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

const adoptionsOf = async (
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  { cliName, backupRoot }: { readonly cliName: string; readonly backupRoot: string },
): Promise<{ readonly adopt: AdoptedPlace[]; readonly claims: ReadonlyMap<string, Claim> }> => {
  const adopt: AdoptedPlace[] = [];
  const claims = new Map<string, Claim>();
  for (const place of declared) {
    if (Object.hasOwn(record?.skills ?? {}, place.name)) continue;
    const adoption = await adoptionOf(place);
    if (adoption.kind === "other") throw skillConflict(adoption.path, cliName);
    if (adoption.kind === "nothing") continue;
    const backup = backupPathOf(backupRoot, place.name, adoption.hash);
    await assertBackupFree(backup, adoption.hash, cliName);
    adopt.push({ ...place, backup });
    for (const [path, claim] of adoption.claims) claims.set(path, claim);
  }
  return { adopt, claims };
};

export const anyAdoptable = async (declared: readonly SkillPlace[]): Promise<boolean> => {
  for (const place of declared) if ((await adoptionOf(place)).kind === "same") return true;
  return false;
};

interface Adopting {
  readonly hash: string;
  readonly backup: string;
  readonly claims: ReadonlyMap<string, Claim>;
}

const adoptingOf = async (
  adopt: readonly AdoptedPlace[],
  cliName: string,
): Promise<ReadonlyMap<string, Adopting>> => {
  const adopting = new Map<string, Adopting>();
  for (const place of adopt) {
    const adoption = await adoptionOf(place);
    if (adoption.kind === "other") throw skillConflict(adoption.path, cliName);
    const { backup } = place;
    if (
      adoption.kind === "nothing" ||
      backupPathOf(dirname(backup), place.name, adoption.hash) !== backup
    ) {
      throw skillConflict(place.copy, cliName);
    }
    adopting.set(place.name, { hash: adoption.hash, backup, claims: adoption.claims });
  }
  return adopting;
};

const adoptedClaimsOf = (adopting: ReadonlyMap<string, Adopting>): ReadonlyMap<string, Claim> =>
  new Map([...adopting.values()].flatMap(({ claims }) => [...claims]));

const recordedLinkOf = (path: string, claim: Claim | undefined): RecordedLink[] => {
  if (claim?.kind === "link") return [{ path, hash: null }];
  if (claim?.kind === "linkCopy") return [{ path, hash: claim.hash }];
  return [];
};

const withAdopted = (
  record: SkillsRecord,
  { name, copy, links }: SkillPlace,
  { hash, claims }: Adopting,
): SkillsRecord => ({
  ...record,
  skills: {
    ...record.skills,
    [name]: { copy, hash, links: links.flatMap((path) => recordedLinkOf(path, claims.get(path))) },
  },
});

export async function planSync(
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  { cliName, backupRoot }: { readonly cliName: string; readonly backupRoot: string },
): Promise<SkillChanges> {
  const adoptions = await adoptionsOf(declared, record, { cliName, backupRoot });
  const claims = new Map([...claimsOf(record), ...adoptions.claims]);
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
  const isAdopted = ({ name }: SkillPlace) => adoptions.adopt.some((skill) => skill.name === name);
  return {
    add: declared.filter((skill) => !isRecorded(skill) && !isAdopted(skill)),
    adopt: adoptions.adopt,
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

export async function applySync(
  changes: SkillChanges,
  record: SkillsRecord | null,
  recordPath: string,
  version: string,
  { cliName, log }: { readonly cliName: string; readonly log: (message: string) => void },
): Promise<SkillChanges> {
  const declared = [...changes.add, ...changes.adopt, ...changes.replace];
  await assertShipped(declared);
  const adopting = await adoptingOf(changes.adopt, cliName);
  const claims = new Map([...claimsOf(record), ...adoptedClaimsOf(adopting)]);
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
  const claimPlaced = async (next: SkillsRecord, target: string, swap: Swap): Promise<void> => {
    try {
      await step(next);
    } catch (error) {
      await undoSwap(target, swap);
      throw error;
    }
    await discardAside(swap.aside, log);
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
    const adopted = adopting.get(skill.name);
    if (adopted !== undefined) {
      await backUp(skill.copy, adopted.backup, adopted.hash, cliName);
      await step(withAdopted(current, skill, adopted));
    }
    const copy = await placeCopy(skill, claims.get(skill.copy), cliName).catch(
      async (error: unknown) => {
        if (adopted !== undefined) await step(withoutPath(current, skill.copy));
        throw error;
      },
    );
    await claimPlaced(withCopy(current, skill.name, skill.copy, copy.hash), skill.copy, copy);
    if (copy.overwrote) overwritten.push(skill.copy);
    for (const path of skill.links) {
      const placed = await placeLink(skill.copy, path, claims.get(path), cliName);
      await claimPlaced(withLink(current, skill.name, placed.link), path, placed);
      if (placed.overwrote) overwritten.push(path);
    }
  }
  await step({ ...declaredOnly(current, declared), version });
  return { ...changes, kept, overwritten };
}
