import { join } from "node:path";

import { z } from "zod";

import { type CliInfo, configDir } from "../index.ts";
import {
  adoptionOf,
  backupRootIn,
  assertBackupFolders,
  assertBackupFree,
  backupPathOf,
  copyBackupIn,
  linkBackupIn,
  moveIntoBackup,
} from "./adopt.ts";
import { skillNameOf } from "./declared.ts";
import { deniedAsWriteDenied, skillConflict } from "./errors.ts";
import { once } from "./once.ts";
import { readInstalled } from "./package.ts";
import {
  EMPTY_RECORD,
  readRecord,
  recordPathIn,
  type RecordedLink,
  type RecordedSkill,
  type SkillsRecord,
  writeRecord,
} from "./record.ts";
import { installedSkills } from "./skill-issues.ts";
import {
  assertLinkFolders,
  assertShipped,
  clearLeftovers,
  copyRootOf,
  homeOf,
  linkFoldersFrom,
  linkFoldersOf,
  linkPathsOf,
  placesOf,
  type SkillEnv,
  type Claim,
  hashOf,
  clearStaged,
  type Leftovers,
  leftoversOf,
  NO_LEFTOVERS,
  discardAside,
  linksTo,
  placeCopy,
  placedHashOf,
  placeLink,
  removeOwned,
  type SkillPlace,
  type Swap,
  standingAt,
  undoSwap,
} from "./skills.ts";
import { presentAt } from "./what-is-at.ts";

const SkillPlaceSchema = z.object({
  name: z.string().describe("The Skill's name, its folder's base name"),
  from: z.string().describe("The Skill folder in the installed package"),
  copy: z.string().describe("Where the Skill is copied"),
  links: z.array(z.string()).describe("Where the copy is linked"),
});

const AdoptedPlaceSchema = SkillPlaceSchema.extend({
  backup: z
    .string()
    .describe(
      "The backup folder inside the CLI's config folder: the old copy under copy/, and folders replaced at link paths under links/<n>",
    ),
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
  readonly leftovers: Leftovers;
  readonly deferred: boolean;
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
  leftovers: z
    .object({
      restore: z
        .array(z.object({ aside: z.string(), path: z.string() }))
        .describe(
          "Folders an earlier run moved aside from a recorded path or a link path of a recorded Skill that is now empty, the last modified of each path's, renamed back to it and then treated as what was there",
        ),
      delete: z
        .array(z.string())
        .describe(
          "The other folders an earlier run moved aside beside recorded paths and link paths of recorded Skills, deleted",
        ),
    })
    .describe("What earlier runs that stopped partway left beside the recorded Skills"),
  deferred: z
    .boolean()
    .describe(
      "With --dry-run, true when leftovers lists any folder to put back or delete: the Skills are planned only once those are handled, so the other lists are empty",
    ),
});

const NO_SKILL_CHANGES: SkillChanges = {
  add: [],
  adopt: [],
  replace: [],
  remove: [],
  kept: [],
  overwritten: [],
  leftovers: NO_LEFTOVERS,
  deferred: false,
};

const claimOfLink = (copy: string, { hash }: RecordedLink): Claim =>
  hash === null ? { kind: "link", copy } : { kind: "linkCopy", hash, copy };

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

type InstalledFrom = (name: string) => string | null;

type ResumedPlace = Pick<SkillPlace, "name" | "copy" | "links">;

type CopyResume =
  | { readonly resumable: false }
  | { readonly resumable: true; readonly hash: string | null };

const isCopyToResume = async (
  { name, copy }: ResumedPlace,
  { hash }: RecordedSkill,
  moved: boolean,
  installedFrom: InstalledFrom,
): Promise<CopyResume> => {
  const present = presentAt(copy);
  if (present === null) return { resumable: true, hash: null };
  if (present.kind !== "folder") return { resumable: false };
  const found = await hashOf(copy);
  if (found === hash) return { resumable: true, hash: found };
  const from = moved ? installedFrom(name) : null;
  const placed = from === null ? null : await placedHashOf(from);
  return found === placed ? { resumable: true, hash: found } : { resumable: false };
};

const isLinkToResume = async (link: string, { copy, links }: RecordedSkill): Promise<boolean> => {
  const present = presentAt(link);
  if (present === null) return true;
  if (present.kind === "link") return linksTo(link, copy);
  const recorded = links.find(({ path }) => path === link)?.hash ?? null;
  return present.kind === "folder" && recorded === (await hashOf(link));
};

const provenCopyOf = async (
  place: ResumedPlace,
  entry: RecordedSkill & { readonly backup: string },
  cliName: string,
  installedFrom: InstalledFrom,
): Promise<string | null> =>
  deniedAsWriteDenied(place.copy, async () => {
    await assertBackupFolders(entry.backup, cliName);
    const moved = presentAt(copyBackupIn(entry.backup)) !== null;
    const copy = await isCopyToResume(place, entry, moved, installedFrom);
    if (!copy.resumable) throw skillConflict(place.copy, cliName);
    for (const link of place.links) {
      if (!(await isLinkToResume(link, entry))) throw skillConflict(link, cliName);
    }
    return copy.hash;
  });

type ProvenCopies = ReadonlyMap<string, string | null>;

interface DeclaredNames {
  readonly names: ReadonlySet<string>;
  readonly installedFrom: InstalledFrom;
}

async function provenCopiesOf(
  record: SkillsRecord | null,
  linkFolders: readonly string[],
  cliName: string,
  declared: () => Promise<DeclaredNames>,
): Promise<ProvenCopies> {
  const proven = new Map<string, string | null>();
  for (const [name, entry] of Object.entries(record?.skills ?? {})) {
    const { backup } = entry;
    if (backup === undefined) continue;
    const { names, installedFrom } = await declared();
    if (!names.has(name)) continue;
    const links = linkPathsOf(linkFolders, name);
    const place = { name, copy: entry.copy, links };
    proven.set(name, await provenCopyOf(place, { ...entry, backup }, cliName, installedFrom));
  }
  return proven;
}

const claimOfProven = (hash: string | null): Claim | undefined =>
  hash === null ? undefined : { kind: "copy", hash };

type Resume =
  | { readonly kind: "check"; readonly installedFrom: InstalledFrom }
  | { readonly kind: "proven"; readonly copies: ProvenCopies };

interface PlanOptions {
  readonly cliName: string;
  readonly backupRoot: string;
  readonly resume: Resume;
}

const provenHashOf = async (
  place: ResumedPlace,
  entry: RecordedSkill & { readonly backup: string },
  { cliName, resume }: PlanOptions,
): Promise<string | null> => {
  if (resume.kind === "check") {
    return provenCopyOf(place, entry, cliName, resume.installedFrom);
  }
  const hash = resume.copies.get(place.name);
  if (hash === undefined) {
    throw new Error(
      `Expected a hash proven before installing for the adopted copy at ${place.copy}, but none was checked.`,
    );
  }
  return hash;
};

const adoptionsOf = async (
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  options: PlanOptions,
): Promise<{ readonly adopt: AdoptedPlace[]; readonly claims: ReadonlyMap<string, Claim> }> => {
  const { cliName, backupRoot } = options;
  const adopt: AdoptedPlace[] = [];
  const claims = new Map<string, Claim>();
  for (const place of declared) {
    const entry = record?.skills[place.name];
    if (entry !== undefined) {
      const { backup } = entry;
      if (backup === undefined) continue;
      const proven = claimOfProven(await provenHashOf(place, { ...entry, backup }, options));
      adopt.push({ ...place, backup });
      if (proven !== undefined) claims.set(place.copy, proven);
      continue;
    }
    const adoption = await adoptionOf(place);
    if (adoption.kind === "other") throw skillConflict(adoption.path, cliName);
    if (adoption.kind === "nothing") continue;
    const backup = backupPathOf(backupRoot, place.name, adoption.hash);
    await assertBackupFree(backup, cliName);
    adopt.push({ ...place, backup });
    claims.set(place.copy, { kind: "copy", hash: adoption.hash });
    for (const [path, claim] of adoption.claims) claims.set(path, claim);
  }
  return { adopt, claims };
};

const placedLinkAt = async (
  path: string,
  { copy, hash }: RecordedSkill,
): Promise<RecordedLink | null> => {
  const present = presentAt(path);
  if (present?.kind === "link") return (await linksTo(path, copy)) ? { path, hash: null } : null;
  if (present?.kind !== "folder" || presentAt(copy)?.kind !== "folder") return null;
  if ((await hashOf(copy)) !== hash) return null;
  const found = await hashOf(path);
  return found === (await placedHashOf(copy)) ? { path, hash: found } : null;
};

const isUnclaimed = (path: string, links: readonly RecordedLink[]): boolean => {
  const recorded = links.find((link) => link.path === path);
  return recorded === undefined || (recorded.hash === null && presentAt(path)?.kind === "folder");
};

const withPlacedLinks = async (
  record: SkillsRecord | null,
  linkFolders: readonly string[],
): Promise<SkillsRecord | null> => {
  if (record === null) return null;
  const skills: Record<string, RecordedSkill> = {};
  for (const [name, entry] of Object.entries(record.skills)) {
    let links = entry.links;
    for (const path of linkPathsOf(linkFolders, name)) {
      const link = await deniedAsWriteDenied(path, async () =>
        isUnclaimed(path, entry.links) ? placedLinkAt(path, entry) : null,
      );
      if (link !== null) links = [...links.filter((earlier) => earlier.path !== path), link];
    }
    skills[name] = { ...entry, links };
  }
  return { ...record, skills };
};

const anyAdoptable = async (declared: readonly SkillPlace[]): Promise<boolean> => {
  for (const place of declared) if ((await adoptionOf(place)).kind === "same") return true;
  return false;
};

const recordedLinkOf = (path: string, claim: Claim | undefined): RecordedLink[] => {
  if (claim?.kind === "link") return [{ path, hash: null }];
  if (claim?.kind === "linkCopy") return [{ path, hash: claim.hash }];
  return [];
};

const withAdopting = async (
  record: SkillsRecord,
  { name, copy, links, backup }: AdoptedPlace,
  cliName: string,
): Promise<SkillsRecord> => {
  if (Object.hasOwn(record.skills, name)) return record;
  const adoption = await adoptionOf({ name, copy, links, from: "" });
  if (adoption.kind !== "same") throw skillConflict(copy, cliName);
  const recordedLinks = links.flatMap((path) => recordedLinkOf(path, adoption.claims.get(path)));
  return {
    ...record,
    skills: {
      ...record.skills,
      [name]: { copy, hash: adoption.hash, links: recordedLinks, backup },
    },
  };
};

async function planSync(
  declared: readonly SkillPlace[],
  record: SkillsRecord | null,
  options: PlanOptions,
): Promise<SkillChanges> {
  const { cliName } = options;
  const adoptions = await adoptionsOf(declared, record, options);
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
      if (claim === undefined) continue;
      disposals.push([path, await disposalOf(path, claim)]);
    }
    const paths = disposals.filter(([, kind]) => kind === "remove").map(([path]) => path);
    if (paths.length > 0) remove.push({ name, paths });
    kept.push(...disposals.filter(([, kind]) => kind === "keep").map(([path]) => path));
  }
  const isAdopted = ({ name }: SkillPlace) => adoptions.adopt.some((skill) => skill.name === name);
  const isRecorded = ({ name }: SkillPlace) => Object.hasOwn(recorded, name);
  return {
    add: declared.filter((skill) => !isRecorded(skill) && !isAdopted(skill)),
    adopt: adoptions.adopt,
    replace: declared.filter((skill) => isRecorded(skill) && !isAdopted(skill)),
    remove,
    kept,
    overwritten,
    leftovers: NO_LEFTOVERS,
    deferred: false,
  };
}

const moveAside = (
  { copy, links }: SkillPlace,
  { hash, backup }: RecordedSkill & { readonly backup: string },
  cliName: string,
): Promise<void> =>
  deniedAsWriteDenied(copy, async () => {
    const copyBackup = copyBackupIn(backup);
    const isOld = presentAt(copy)?.kind === "folder" && (await hashOf(copy)) === hash;
    if (isOld && presentAt(copyBackup) === null) {
      await moveIntoBackup(copy, copyBackup, backup, cliName);
    }
    for (const [i, link] of links.entries()) {
      const linkBackup = linkBackupIn(backup, i);
      const isFolder = presentAt(link)?.kind === "folder";
      if (isFolder && presentAt(linkBackup) === null) {
        await moveIntoBackup(link, linkBackup, backup, cliName);
      }
    }
  });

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
  const same = earlier?.copy === copy;
  const links = same ? earlier.links : [];
  const backup = same ? earlier.backup : undefined;
  const entry = backup === undefined ? { copy, hash, links } : { copy, hash, links, backup };
  return { ...record, skills: { ...record.skills, [name]: entry } };
};

const adopted = (record: SkillsRecord): SkillsRecord => ({
  ...record,
  skills: Object.fromEntries(
    Object.entries(record.skills).map(([name, { copy, hash, links }]) => [
      name,
      { copy, hash, links },
    ]),
  ),
});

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

const leftoversIn = (
  record: SkillsRecord | null,
  linkFolders: readonly string[],
): Promise<Leftovers> => {
  const paths = Object.entries(record?.skills ?? {}).flatMap(([name, entry]) => [
    ...pathsOf(entry),
    ...linkPathsOf(linkFolders, name),
  ]);
  return leftoversOf([...new Set(paths)]);
};

async function applySync(
  changes: SkillChanges,
  record: SkillsRecord | null,
  recordPath: string,
  version: string,
  {
    cliName,
    log,
    proven,
  }: {
    readonly cliName: string;
    readonly log: (message: string) => void;
    readonly proven: ProvenCopies;
  },
): Promise<SkillChanges> {
  const declared = [...changes.add, ...changes.adopt, ...changes.replace];
  await assertShipped(declared);
  const touched = [
    ...changes.remove.flatMap(({ paths }) => paths),
    ...declared.flatMap(({ copy, links }) => [copy, ...links]),
  ];
  for (const path of touched) await clearStaged(path);
  let current: SkillsRecord = { ...(record ?? EMPTY_RECORD), version: null };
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
  for (const skill of changes.adopt) await step(await withAdopting(current, skill, cliName));
  const claims = new Map([...claimsOf(record), ...claimsOf(current)]);
  const kept = [...changes.kept];
  for (const path of changes.remove.flatMap(({ paths }) => paths)) {
    const claim = claims.get(path);
    if (claim === undefined) continue;
    if ((await removeOwned(path, claim, log)) === "kept") kept.push(path);
    await step(withoutPath(current, path));
  }
  if (changes.kept.length > 0) await step(changes.kept.reduce(withoutPath, current));
  const adoptingClaim = ({ hash }: RecordedSkill, name: string): Claim | undefined => {
    const found = proven.get(name);
    return found === undefined ? { kind: "copy", hash } : claimOfProven(found);
  };
  const overwritten: string[] = [];
  for (const skill of declared) {
    const entry = current.skills[skill.name];
    const adopting = entry?.backup === undefined ? null : { ...entry, backup: entry.backup };
    if (adopting !== null) await moveAside(skill, adopting, cliName);
    const claim = adopting === null ? claims.get(skill.copy) : adoptingClaim(adopting, skill.name);
    const copy = await placeCopy(skill, claim, cliName);
    await claimPlaced(withCopy(current, skill.name, skill.copy, copy.hash), skill.copy, copy);
    if (copy.overwrote) overwritten.push(skill.copy);
    for (const path of skill.links) {
      const placed = await placeLink(skill.copy, path, claims.get(path), cliName);
      await claimPlaced(withLink(current, skill.name, placed.link), path, placed);
      if (placed.overwrote) overwritten.push(path);
    }
  }
  await step({ ...adopted(declaredOnly(current, declared)), version });
  return { ...changes, kept, overwritten };
}

interface SyncEnv extends SkillEnv {
  readonly XDG_CONFIG_HOME?: string | undefined;
}

const anyLeftovers = ({ restore, delete: deleted }: Leftovers): boolean =>
  restore.length > 0 || deleted.length > 0;

const installedFromIn =
  (packageDir: string): InstalledFrom =>
  (name) => {
    const path = installedSkills(packageDir).find((skill) => skillNameOf(skill) === name);
    return path === undefined ? null : join(packageDir, path);
  };

interface DeclaredSkills {
  readonly packageDir: string;
  readonly skills: readonly string[];
}

export type DeclaredSource = () => Promise<DeclaredSkills>;

export type SyncWhen =
  | { readonly kind: "always" }
  | { readonly kind: "versionChanged"; readonly version: string };

type SkillPreview =
  | { readonly kind: "plan"; readonly skills: SkillChanges }
  | {
      readonly kind: "recoveryPending";
      readonly leftovers: Leftovers;
      readonly skills: SkillChanges;
    };

interface SkillSyncRun {
  readonly declared: DeclaredSource;
  readonly install: () => Promise<string>;
  readonly log: (message: string) => void;
}

/**
 * Syncs `always`, or on `versionChanged` only as [ADR 0024](../../../../docs/adr/0024-setup-adopts-the-same-skill-installed-earlier.md) decides for `update`, judged by the preview on `declared` and by the run again on the installed package.
 * Reads the self-validating `declared` at most once, after recovering what a stopped run left; `install` returns the installed package's folder, and the sync never runs npm itself.
 */
export interface SkillSync {
  readonly preview: (declared: DeclaredSource) => Promise<SkillPreview>;
  readonly run: (steps: SkillSyncRun) => Promise<SkillChanges>;
}

const NOTHING_PROVEN: ProvenCopies = new Map();

export function skillSync(
  cli: CliInfo,
  env: SyncEnv,
  links: readonly string[] | undefined,
  when: SyncWhen,
): SkillSync {
  const home = homeOf(env);
  const copyRoot = copyRootOf(home);
  const folders = linkFoldersOf(links, env, home);
  const config = configDir(cli, { HOME: home, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
  const recordPath = recordPathIn(config);
  const backupRoot = backupRootIn(config);
  const recorded = async () =>
    withPlacedLinks(await readRecord(recordPath, cli.name, copyRoot), folders);
  const assertFolders = () =>
    assertLinkFolders(folders, copyRoot, linkFoldersFrom(links), cli.name);
  const placesIn = ({ packageDir, skills }: DeclaredSkills) =>
    placesOf(skills, packageDir, copyRoot, folders);
  const planned = (
    declared: DeclaredSkills,
    record: SkillsRecord | null,
    resume: Resume = { kind: "check", installedFrom: installedFromIn(declared.packageDir) },
  ): Promise<SkillChanges> =>
    planSync(placesIn(declared), record, { cliName: cli.name, backupRoot, resume });
  const judge = async (declared: DeclaredSkills, record: SkillsRecord | null): Promise<void> => {
    await planned(declared, record);
  };
  const syncs = async (
    rule: SyncWhen,
    record: SkillsRecord | null,
    declared: DeclaredSource,
  ): Promise<boolean> => {
    if (rule.kind === "always") return true;
    if (record === null) return anyAdoptable(placesIn(await declared()));
    return record.version !== rule.version;
  };
  const provenCopies = (
    record: SkillsRecord | null,
    declared: DeclaredSource,
  ): Promise<ProvenCopies> =>
    provenCopiesOf(record, folders, cli.name, async () => {
      const skills = await declared();
      return {
        names: new Set(placesIn(skills).map(({ name }) => name)),
        installedFrom: installedFromIn(skills.packageDir),
      };
    });
  return {
    preview: async (declared) => {
      const read = once(declared);
      const record = await recorded();
      const leftovers = await leftoversIn(record, folders);
      if (anyLeftovers(leftovers)) {
        await assertFolders();
        const skills = { ...NO_SKILL_CHANGES, leftovers, deferred: true };
        return { kind: "recoveryPending", leftovers, skills };
      }
      if (when.kind === "versionChanged" && record === null && (await read()).skills.length > 0) {
        await assertFolders();
      }
      if (!(await syncs(when, record, read))) return { kind: "plan", skills: NO_SKILL_CHANGES };
      await assertFolders();
      return { kind: "plan", skills: await planned(await read(), record) };
    },
    run: async ({ declared, install, log }) => {
      const read = once(declared);
      const cleared = await leftoversIn(await recorded(), folders);
      await clearLeftovers(cleared);
      const before = await recorded();
      const proving = before !== null && (await syncs(when, before, read));
      if (when.kind === "always" || proving || anyLeftovers(cleared)) await assertFolders();
      if (proving && anyLeftovers(cleared)) await judge(await read(), before);
      const proven = proving ? await provenCopies(before, read) : NOTHING_PROVEN;
      const installedDir = await install();
      const record = await recorded();
      const installedPackage = once(async () => ({
        packageDir: installedDir,
        skills: installedSkills(installedDir),
      }));
      const versionOf = () => readInstalled(installedDir).version;
      const after: SyncWhen =
        when.kind === "always" ? when : { kind: "versionChanged", version: versionOf() };
      if (!(await syncs(after, record, installedPackage))) {
        return { ...NO_SKILL_CHANGES, leftovers: cleared };
      }
      const installed = await installedPackage();
      await assertFolders();
      const changes = await planned(installed, record, { kind: "proven", copies: proven });
      const synced = await applySync(changes, record, recordPath, versionOf(), {
        cliName: cli.name,
        log,
        proven,
      });
      return { ...synced, leftovers: cleared };
    },
  };
}
