import { randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

import { errnoOf } from "../internal/guards.ts";
import { messageOf } from "../internal/message.ts";
import { adoptionOf } from "./adopt.ts";
import { deniedAsWriteDenied, skillConflict } from "./errors.ts";
import {
  EMPTY_RECORD,
  readRecord,
  recordPathIn,
  type RecordedLink,
  type RecordedSkill,
  type SkillsRecord,
  type StoredRecord,
  writeRecord,
} from "./record.ts";
import { linkPathsOf, type SkillPlace } from "./skill-places.ts";
import { type Claim, hashOf, linksTo, type Standing, standingIfThere } from "./skill-standing.ts";
import { followedAt, presentAt } from "./what-is-at.ts";

export interface AdoptedPlace extends SkillPlace {
  readonly backup: string;
}

export interface SkillRemoval {
  readonly name: string;
  readonly paths: readonly string[];
}

export interface SyncPlan {
  readonly add: readonly SkillPlace[];
  readonly adopt: readonly AdoptedPlace[];
  readonly replace: readonly SkillPlace[];
  readonly remove: readonly SkillRemoval[];
  readonly kept: readonly string[];
}

interface Applied {
  readonly kept: readonly string[];
  readonly overwritten: readonly string[];
}

interface Restore {
  readonly aside: string;
  readonly path: string;
}

export interface Leftovers {
  readonly restore: readonly Restore[];
  readonly delete: readonly string[];
}

export const NO_LEFTOVERS: Leftovers = { restore: [], delete: [] };

export type ProvenCopies = ReadonlyMap<string, string | null>;

export type InstalledFrom = (name: string) => string | null;

export type ResumedPlace = Pick<SkillPlace, "name" | "copy" | "links">;

export type AdoptingSkill = RecordedSkill & { readonly backup: string };

const claimOfLink = (copy: string, { hash }: RecordedLink): Claim =>
  hash === null ? { kind: "link", copy } : { kind: "linkCopy", hash, copy };

export const claimsOf = (record: SkillsRecord | null): ReadonlyMap<string, Claim> =>
  new Map(
    Object.values(record?.skills ?? {}).flatMap(({ copy, hash, links }) => [
      [copy, { kind: "copy", hash }] as const,
      ...links.map((link) => [link.path, claimOfLink(copy, link)] as const),
    ]),
  );

export const pathsOf = ({ copy, links }: RecordedSkill): string[] => [
  ...links.map(({ path }) => path),
  copy,
];

export const claimOfProven = (hash: string | null): Claim | undefined =>
  hash === null ? undefined : { kind: "copy", hash };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const siblingName = (path: string, role: "new" | "old", id: string): string =>
  `.${basename(path)}-${role}-${id}`;

const siblingOf = (path: string, role: "new" | "old"): string =>
  join(dirname(path), siblingName(path, role, randomUUID()));

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const siblingPattern = (path: string, role: "new" | "old"): RegExp =>
  new RegExp(`^${escapeRegExp(siblingName(path, role, ""))}${UUID}$`);

const entriesOf = async (folder: string): Promise<readonly string[]> =>
  followedAt(folder)?.kind === "folder" ? readdir(folder) : [];

const siblingsOf = async (target: string, role: "new" | "old"): Promise<readonly string[]> => {
  const pattern = siblingPattern(target, role);
  return (await entriesOf(dirname(target)))
    .filter((entry) => pattern.test(entry))
    .map((entry) => join(dirname(target), entry));
};

const removeAll = async (paths: readonly string[]): Promise<void> => {
  for (const path of paths) await rm(path, { recursive: true, force: true });
};

const clearStaged = (target: string): Promise<void> =>
  deniedAsWriteDenied(dirname(target), async () => removeAll(await siblingsOf(target, "new")));

const lastModifiedOf = async (paths: readonly string[]): Promise<string | undefined> => {
  const dated = await Promise.all(
    paths.map(async (path) => ({ path, mtime: (await lstat(path)).mtimeMs })),
  );
  return dated.toSorted((a, b) => b.mtime - a.mtime || (a.path < b.path ? 1 : -1))[0]?.path;
};

const exists = (path: string): boolean => presentAt(path) !== null;

const leftoversAt = async (target: string): Promise<Leftovers> => {
  const asides = await siblingsOf(target, "old");
  const aside = exists(target) ? undefined : await lastModifiedOf(asides);
  return {
    restore: aside === undefined ? [] : [{ aside, path: target }],
    delete: asides.filter((path) => path !== aside),
  };
};

const leftoversOf = async (targets: readonly string[]): Promise<Leftovers> => {
  const found = await Promise.all(
    targets.map((target) => deniedAsWriteDenied(dirname(target), () => leftoversAt(target))),
  );
  return {
    restore: found.flatMap(({ restore }) => restore),
    delete: found.flatMap((leftovers) => leftovers.delete),
  };
};

async function clearLeftovers(leftovers: Leftovers): Promise<void> {
  for (const { aside, path } of leftovers.restore) {
    await deniedAsWriteDenied(path, () => rename(aside, path));
  }
  for (const path of leftovers.delete) {
    await deniedAsWriteDenied(path, () => rm(path, { recursive: true, force: true }));
  }
}

const standingAside = async (
  backup: string,
  path: string,
  claim: Claim | undefined,
): Promise<Standing> => {
  try {
    const standing = await standingIfThere(backup, claim);
    if (standing === null) throw new Error(`${backup} was gone right after it was moved aside.`);
    return standing;
  } catch (error) {
    await rename(backup, path);
    throw error;
  }
};

const moveAsideIfThere = async (path: string, backup: string): Promise<boolean> => {
  if (!exists(path)) return false;
  await rename(path, backup);
  return true;
};

interface Swap {
  readonly aside: string | null;
  readonly overwrote: boolean;
}

async function swapIn(
  staged: string,
  target: string,
  claim: Claim | undefined,
  cliName: string,
): Promise<Swap> {
  const backup = siblingOf(target, "old");
  if (!(await moveAsideIfThere(target, backup))) {
    await rename(staged, target);
    return { aside: null, overwrote: false };
  }
  const standing = await standingAside(backup, target, claim);
  if (standing === "theirs") {
    await rename(backup, target);
    throw skillConflict(target, cliName);
  }
  try {
    await rename(staged, target);
  } catch (error) {
    await rename(backup, target);
    throw error;
  }
  return { aside: backup, overwrote: standing === "changed" };
}

const undoSwap = (target: string, { aside }: Swap): Promise<void> =>
  deniedAsWriteDenied(target, async () => {
    const placed = siblingOf(target, "new");
    await rename(target, placed);
    if (aside !== null) await rename(aside, target);
    await rm(placed, { recursive: true, force: true });
  });

const discardAside = async (
  aside: string | null,
  log: (message: string) => void,
): Promise<void> => {
  if (aside === null) return;
  try {
    await rm(aside, { recursive: true, force: true });
  } catch (error) {
    const reason = messageOf(error);
    log(`Could not delete ${aside}, which the sync replaced (${reason}); delete it by hand.`);
  }
};

const staging = async <T>(target: string, step: (staged: string) => Promise<T>): Promise<T> =>
  deniedAsWriteDenied(target, async () => {
    await mkdir(dirname(target), { recursive: true });
    const staged = siblingOf(target, "new");
    try {
      return await step(staged);
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  });

// Windows without developer mode refuses symlinks with EPERM, and some file systems have none.
const NO_SYMLINK = new Set(["EPERM", "EACCES", "ENOTSUP", "EINVAL"]);

const trySymlink = async (target: string, path: string): Promise<boolean> => {
  try {
    await symlink(target, path, "dir");
    return true;
  } catch (error) {
    if (NO_SYMLINK.has(errnoOf(error) ?? "")) return false;
    throw error;
  }
};

const COPYING = { recursive: true, dereference: true } as const;

const linkOrCopy = async (source: string, path: string, folder: string): Promise<boolean> => {
  const target = relative(folder, await realpath(source));
  const linked = !isAbsolute(target) && (await trySymlink(target, path));
  if (!linked) await cp(source, path, COPYING);
  return linked;
};

const placedHashOf = async (from: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-skill-"));
  try {
    await cp(from, join(dir, "skill"), COPYING);
    return await hashOf(join(dir, "skill"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

interface PlacedCopy extends Swap {
  readonly hash: string;
}

const placeCopy = (
  { from, copy }: SkillPlace,
  claim: Claim | undefined,
  cliName: string,
  beforeSwap: (hash: string) => Promise<void>,
): Promise<PlacedCopy> =>
  staging(copy, async (staged) => {
    await cp(from, staged, COPYING);
    const hash = await hashOf(staged);
    await beforeSwap(hash);
    return { ...(await swapIn(staged, copy, claim, cliName)), hash };
  });

interface PlacedLink extends Swap {
  readonly link: RecordedLink;
}

const placeLink = (
  copy: string,
  link: string,
  claim: Claim | undefined,
  cliName: string,
): Promise<PlacedLink> =>
  staging(link, async (staged) => {
    const linked = await linkOrCopy(copy, staged, await realpath(dirname(link)));
    const hash = linked ? null : await hashOf(staged);
    return { ...(await swapIn(staged, link, claim, cliName)), link: { path: link, hash } };
  });

type Removal = "removed" | "kept" | "gone";

const removeOwned = (
  path: string,
  claim: Claim,
  log: (message: string) => void,
): Promise<Removal> =>
  deniedAsWriteDenied(path, async () => {
    const backup = siblingOf(path, "old");
    if (!(await moveAsideIfThere(path, backup))) return "gone";
    if ((await standingAside(backup, path, claim)) === "ours") {
      await discardAside(backup, log);
      return "removed";
    }
    await rename(backup, path);
    return "kept";
  });

const BACKUP_FOLDER = "skills-backup";

const HASH_IN_NAME = 12;

const copyBackupIn = (backup: string): string => join(backup, "copy");

const linkBackupIn = (backup: string, index: number): string =>
  join(backup, "links", String(index));

const assertBackupFolders = (backup: string, cliName: string): Promise<void> =>
  deniedAsWriteDenied(backup, async () => {
    const root = dirname(backup);
    const present = presentAt(root);
    if (present !== null && present.kind !== "folder") throw skillConflict(root, cliName);
  });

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

const moveIntoBackup = (from: string, to: string, backup: string, cliName: string): Promise<void> =>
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

const moveAside = (
  { copy, links }: SkillPlace,
  { hash, backup }: AdoptingSkill,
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
  record: SkillsRecord,
  linkFolders: readonly string[],
): Promise<SkillsRecord> => {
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

const withPendingCopy = async (
  { version, skills, pending }: StoredRecord,
  copyRoot: string,
): Promise<SkillsRecord> => {
  const record = { version, skills };
  if (pending === undefined) return record;
  const copy = join(copyRoot, pending.name);
  const placed = await deniedAsWriteDenied(
    copy,
    async () => presentAt(copy)?.kind === "folder" && (await hashOf(copy)) === pending.hash,
  );
  return placed ? withCopy(record, pending.name, copy, pending.hash) : record;
};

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

interface ApplyRun {
  readonly log: (message: string) => void;
  readonly proven: ProvenCopies;
}

/**
 * Every change Skill Sync makes on disk: `skills.json`, the `-new-` and `-old-` folders beside a Skill path, swaps, Adopt backups and recovering what a stopped run left.
 * `recorded` reads the record with what a stopped run placed but did not record; `apply` writes the record after each step, so a run stopped at any point is finished by the next, as [ADR 0024](../../../../docs/adr/0024-setup-adopts-the-same-skill-installed-earlier.md) defends.
 */
export interface SkillJournal {
  readonly recorded: () => Promise<SkillsRecord | null>;
  readonly leftovers: () => Promise<Leftovers>;
  readonly recover: () => Promise<Leftovers>;
  readonly backupFor: (name: string, hash: string) => Promise<string>;
  readonly provenCopy: (
    place: ResumedPlace,
    entry: AdoptingSkill,
    installedFrom: InstalledFrom,
  ) => Promise<string | null>;
  readonly apply: (
    plan: SyncPlan,
    record: SkillsRecord | null,
    version: string,
    run: ApplyRun,
  ) => Promise<Applied>;
}

interface JournalPlaces {
  readonly configDir: string;
  readonly copyRoot: string;
  readonly linkFolders: readonly string[];
  readonly cliName: string;
}

export function skillJournal({
  configDir,
  copyRoot,
  linkFolders,
  cliName,
}: JournalPlaces): SkillJournal {
  const recordPath = recordPathIn(configDir);
  const backupRoot = join(configDir, BACKUP_FOLDER);
  const recorded = async (): Promise<SkillsRecord | null> => {
    const record = await readRecord(recordPath, cliName, copyRoot);
    if (record === null) return null;
    return withPlacedLinks(await withPendingCopy(record, copyRoot), linkFolders);
  };

  const leftovers = async (): Promise<Leftovers> => {
    const paths = Object.entries((await recorded())?.skills ?? {}).flatMap(([name, entry]) => [
      ...pathsOf(entry),
      ...linkPathsOf(linkFolders, name),
    ]);
    return leftoversOf([...new Set(paths)]);
  };

  const backupFor = async (name: string, hash: string): Promise<string> => {
    const backup = join(backupRoot, `${name}-${hash.slice(0, HASH_IN_NAME)}`);
    await assertBackupFolders(backup, cliName);
    if (presentAt(backup) !== null) throw skillConflict(backup, cliName);
    return backup;
  };

  const provenCopy = (
    place: ResumedPlace,
    entry: AdoptingSkill,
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

  const apply = async (
    plan: SyncPlan,
    record: SkillsRecord | null,
    version: string,
    { log, proven }: ApplyRun,
  ): Promise<Applied> => {
    const declared = [...plan.add, ...plan.adopt, ...plan.replace];
    const touched = [
      ...plan.remove.flatMap(({ paths }) => paths),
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
    for (const skill of plan.adopt) await step(await withAdopting(current, skill, cliName));
    const claims = new Map([...claimsOf(record), ...claimsOf(current)]);
    const kept = [...plan.kept];
    for (const path of plan.remove.flatMap(({ paths }) => paths)) {
      const claim = claims.get(path);
      if (claim === undefined) continue;
      if ((await removeOwned(path, claim, log)) === "kept") kept.push(path);
      await step(withoutPath(current, path));
    }
    if (plan.kept.length > 0) await step(plan.kept.reduce(withoutPath, current));
    const adoptingClaim = ({ hash }: RecordedSkill, name: string): Claim | undefined => {
      const found = proven.get(name);
      return found === undefined ? { kind: "copy", hash } : claimOfProven(found);
    };
    const overwritten: string[] = [];
    for (const skill of declared) {
      const entry = current.skills[skill.name];
      const adopting = entry?.backup === undefined ? null : { ...entry, backup: entry.backup };
      if (adopting !== null) await moveAside(skill, adopting, cliName);
      const claim =
        adopting === null ? claims.get(skill.copy) : adoptingClaim(adopting, skill.name);
      const copy = await placeCopy(skill, claim, cliName, (hash) =>
        writeRecord(recordPath, { ...current, pending: { name: skill.name, hash } }),
      );
      await claimPlaced(withCopy(current, skill.name, skill.copy, copy.hash), skill.copy, copy);
      if (copy.overwrote) overwritten.push(skill.copy);
      for (const path of skill.links) {
        const placed = await placeLink(skill.copy, path, claims.get(path), cliName);
        await claimPlaced(withLink(current, skill.name, placed.link), path, placed);
        if (placed.overwrote) overwritten.push(path);
      }
    }
    await step({ ...adopted(declaredOnly(current, declared)), version });
    return { kept, overwritten };
  };

  return {
    recorded,
    leftovers,
    recover: async () => {
      const found = await leftovers();
      await clearLeftovers(found);
      return found;
    },
    backupFor,
    provenCopy,
    apply,
  };
}
