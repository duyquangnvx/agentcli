import { join } from "node:path";

import { z } from "zod";

import { type CliInfo, configDir } from "../index.ts";
import { adoptionOf } from "./adopt.ts";
import { skillNameOf } from "./declared.ts";
import { skillConflict } from "./errors.ts";
import { once } from "./once.ts";
import { type InstalledPackage, readInstalled } from "./package.ts";
import type { SkillsRecord } from "./record.ts";
import { installedSkills, installedSkillsOf } from "./skill-issues.ts";
import {
  type AdoptedPlace,
  type AdoptingSkill,
  claimOfProven,
  claimsOf,
  type InstalledFrom,
  type Leftovers,
  NO_LEFTOVERS,
  pathsOf,
  type ProvenCopies,
  type ResumedPlace,
  type SkillJournal,
  skillJournal,
  type SkillRemoval,
  type SyncPlan,
} from "./skill-journal.ts";
import {
  assertLinkFolders,
  assertShipped,
  copyRootOf,
  homeOf,
  linkFoldersFrom,
  linkFoldersOf,
  linkPathsOf,
  placesOf,
  type SkillEnv,
  type SkillPlace,
} from "./skill-places.ts";
import { type Claim, standingAt } from "./skill-standing.ts";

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

export interface SkillChanges extends SyncPlan {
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

interface DeclaredNames {
  readonly names: ReadonlySet<string>;
  readonly installedFrom: InstalledFrom;
}

async function provenCopiesOf(
  record: SkillsRecord | null,
  linkFolders: readonly string[],
  journal: SkillJournal,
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
    proven.set(name, await journal.provenCopy(place, { ...entry, backup }, installedFrom));
  }
  return proven;
}

type Resume =
  | { readonly kind: "check"; readonly installedFrom: InstalledFrom }
  | { readonly kind: "proven"; readonly copies: ProvenCopies };

interface PlanOptions {
  readonly cliName: string;
  readonly journal: SkillJournal;
  readonly resume: Resume;
}

const provenHashOf = async (
  place: ResumedPlace,
  entry: AdoptingSkill,
  { journal, resume }: PlanOptions,
): Promise<string | null> => {
  if (resume.kind === "check") return journal.provenCopy(place, entry, resume.installedFrom);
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
  const { cliName, journal } = options;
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
    const backup = await journal.backupFor(place.name, adoption.hash);
    adopt.push({ ...place, backup });
    claims.set(place.copy, { kind: "copy", hash: adoption.hash });
    for (const [path, claim] of adoption.claims) claims.set(path, claim);
  }
  return { adopt, claims };
};

const anyAdoptable = async (declared: readonly SkillPlace[]): Promise<boolean> => {
  for (const place of declared) if ((await adoptionOf(place)).kind === "same") return true;
  return false;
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

interface SkillSyncDone {
  readonly skills: SkillChanges;
  readonly installed: InstalledPackage;
}

/**
 * Syncs `always`, or on `versionChanged` only as [ADR 0024](../../../../docs/adr/0024-setup-adopts-the-same-skill-installed-earlier.md) decides for `update`, judged by the preview on `declared` and by the run again on the installed package.
 * Reads the self-validating `declared` at most once, after recovering what a stopped run left; `install` returns the installed package's folder, whose `package.json` the run reads once and returns, and the sync never runs npm itself.
 */
export interface SkillSync {
  readonly preview: (declared: DeclaredSource) => Promise<SkillPreview>;
  readonly run: (steps: SkillSyncRun) => Promise<SkillSyncDone>;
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
  const journal = skillJournal({
    configDir: config,
    copyRoot,
    linkFolders: folders,
    cliName: cli.name,
  });
  const { recorded } = journal;
  const assertFolders = () =>
    assertLinkFolders(folders, copyRoot, linkFoldersFrom(links), cli.name);
  const placesIn = ({ packageDir, skills }: DeclaredSkills) =>
    placesOf(skills, packageDir, copyRoot, folders);
  const planned = (
    declared: DeclaredSkills,
    record: SkillsRecord | null,
    resume: Resume = { kind: "check", installedFrom: installedFromIn(declared.packageDir) },
  ): Promise<SkillChanges> =>
    planSync(placesIn(declared), record, { cliName: cli.name, journal, resume });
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
    provenCopiesOf(record, folders, journal, async () => {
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
      const leftovers = await journal.leftovers();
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
      const cleared = await journal.recover();
      const before = await recorded();
      const proving = before !== null && (await syncs(when, before, read));
      if (when.kind === "always" || proving || anyLeftovers(cleared)) await assertFolders();
      if (proving && anyLeftovers(cleared)) await judge(await read(), before);
      const proven = proving ? await provenCopies(before, read) : NOTHING_PROVEN;
      const installedDir = await install();
      const record = await recorded();
      const installed = readInstalled(installedDir);
      const { packageDir } = installed;
      const installedDeclared = once(async () => ({
        packageDir,
        skills: installedSkillsOf(packageDir, installed.declaration),
      }));
      const after: SyncWhen =
        when.kind === "always" ? when : { kind: "versionChanged", version: installed.version() };
      if (!(await syncs(after, record, installedDeclared))) {
        return { skills: { ...NO_SKILL_CHANGES, leftovers: cleared }, installed };
      }
      const declaring = await installedDeclared();
      await assertFolders();
      const changes = await planned(declaring, record, { kind: "proven", copies: proven });
      await assertShipped([...changes.add, ...changes.adopt, ...changes.replace]);
      const version = installed.version();
      const applied = await journal.apply(changes, record, version, { log, proven });
      return { skills: { ...changes, ...applied, leftovers: cleared }, installed };
    },
  };
}
