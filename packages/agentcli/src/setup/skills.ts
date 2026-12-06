import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";

import { errnoOf } from "../internal/guards.ts";
import { homeFolder } from "../internal/home.ts";
import { messageOf } from "../internal/message.ts";
import { skillNameOf } from "./declared.ts";
import {
  claudeConfigInCopies,
  claudeConfigNotFolder,
  claudeConfigUnresolvable,
  deniedAsWriteDenied,
  deniedSync,
  folderInTheWay,
  skillConflict,
  skillMissing,
} from "./errors.ts";
import { inTheWayOf, isWithin, realpathLoose } from "./paths.ts";
import type { RecordedLink } from "./record.ts";
import {
  type BlockedWhy,
  followedAt,
  isRegularFile,
  type Present,
  presentAt,
  realpathOf,
  type WhatIsAt,
  whatIsAt,
} from "./what-is-at.ts";

export interface SkillPlace {
  readonly name: string;
  readonly from: string;
  readonly copy: string;
  readonly links: readonly string[];
}

export type Claim =
  | { readonly kind: "copy"; readonly hash: string }
  | { readonly kind: "link"; readonly copy: string }
  | { readonly kind: "linkCopy"; readonly hash: string; readonly copy: string };

export interface SkillEnv {
  readonly HOME?: string | undefined;
  readonly CLAUDE_CONFIG_DIR?: string | undefined;
}

export const homeOf = (env: SkillEnv): string => {
  const home = homeFolder(env);
  if (home === undefined) {
    throw new Error(
      "setup: expected HOME in env, got none; under cli.run, pass HOME in options.env.",
    );
  }
  return normalize(home);
};

export const copyRootOf = (home: string): string => join(home, ".agents", "skills");

const HOME_PREFIX = "~/";

export const isLinkFolder = (folder: string): boolean =>
  folder === "~" || folder.startsWith(HOME_PREFIX) || isAbsolute(folder);

const expandHome = (folder: string, home: string): string => {
  if (folder === "~") return normalize(home);
  if (folder.startsWith(HOME_PREFIX)) return join(home, folder.slice(HOME_PREFIX.length));
  return normalize(folder);
};

export const linkFoldersOf = (
  links: readonly string[] | undefined,
  env: SkillEnv,
  home: string,
): readonly string[] => {
  if (links !== undefined) return links.map((folder) => expandHome(folder, home));
  const { CLAUDE_CONFIG_DIR } = env;
  return [CLAUDE_CONFIG_DIR ? join(CLAUDE_CONFIG_DIR, "skills") : join(home, ".claude", "skills")];
};

export type LinkFoldersFrom = "links" | "CLAUDE_CONFIG_DIR";

export const linkFoldersFrom = (links: readonly string[] | undefined): LinkFoldersFrom =>
  links === undefined ? "CLAUDE_CONFIG_DIR" : "links";

const CLAUDE_SKILLS = "$CLAUDE_CONFIG_DIR/skills";

const UNRESOLVABLE: ReadonlyMap<BlockedWhy, string> = new Map([
  ["loop", "is reached through too many symlinks or a symlink loop"],
  ["name too long", "has a path component longer than the file system allows"],
]);

type ResolvedFolder =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "unresolvable"; readonly reason: string };

const unresolvableReason = (answer: WhatIsAt): string | undefined => {
  const followed = answer.kind === "link" ? answer.target() : answer;
  return followed.kind === "blocked" ? UNRESOLVABLE.get(followed.why) : undefined;
};

const resolvedFolder = (folder: string): ResolvedFolder => {
  const reason = unresolvableReason(whatIsAt(folder));
  if (reason !== undefined) return { kind: "unresolvable", reason };
  return { kind: "path", path: realpathLoose(folder) };
};

const realLinkFolder = async (folder: string, from: LinkFoldersFrom): Promise<string> => {
  const resolved = deniedSync(from === "links" ? folder : CLAUDE_SKILLS, () =>
    resolvedFolder(folder),
  );
  if (resolved.kind === "path") return resolved.path;
  if (from === "CLAUDE_CONFIG_DIR") throw claudeConfigUnresolvable(resolved.reason);
  throw new Error(`The Skill links folder ${folder} ${resolved.reason}.`);
};

const assertNothingInTheWay = async (
  folder: string,
  from: LinkFoldersFrom | "copies",
  cliName: string,
): Promise<void> => {
  const shown = from === "CLAUDE_CONFIG_DIR" ? CLAUDE_SKILLS : folder;
  const absolute = resolve(folder);
  const inTheWay = deniedSync(shown, () => inTheWayOf(absolute));
  if (inTheWay === null) return;
  if (from === "CLAUDE_CONFIG_DIR" && inTheWay.path !== absolute) throw claudeConfigNotFolder();
  throw folderInTheWay(inTheWay, cliName);
};

export async function assertLinkFolders(
  folders: readonly string[],
  copyRoot: string,
  from: LinkFoldersFrom,
  cliName: string,
): Promise<void> {
  await assertNothingInTheWay(copyRoot, "copies", cliName);
  const realRoot = deniedSync(copyRoot, () => realpathLoose(copyRoot));
  const seen = new Map<string, string>();
  for (const folder of folders) {
    const real = await realLinkFolder(folder, from);
    await assertNothingInTheWay(folder, from, cliName);
    if (isWithin(real, realRoot)) {
      if (from === "CLAUDE_CONFIG_DIR") throw claudeConfigInCopies();
      throw new Error(
        `The Skill links folder ${folder} is ${realRoot} or lies inside it, where the Skills are copied.`,
      );
    }
    const earlier = seen.get(real);
    if (earlier !== undefined) {
      throw new Error(`The Skill links folders ${earlier} and ${folder} are one folder, ${real}.`);
    }
    seen.set(real, folder);
  }
}

export const linkPathsOf = (linkFolders: readonly string[], name: string): string[] =>
  linkFolders.map((folder) => join(folder, name));

export const placesOf = (
  skills: readonly string[],
  packageDir: string,
  copyRoot: string,
  linkFolders: readonly string[],
): SkillPlace[] =>
  skills.map((path) => {
    const name = skillNameOf(path);
    if (name === null) throw new Error(`Skill "${path}" has no name to install it under.`);
    return {
      name,
      from: join(packageDir, path),
      copy: join(copyRoot, name),
      links: linkPathsOf(linkFolders, name),
    };
  });

const exists = (path: string): boolean => presentAt(path) !== null;

const SKILL_FILE = "SKILL.md";

export async function assertShipped(skills: readonly SkillPlace[]): Promise<void> {
  for (const { from } of skills) {
    const skillFile = join(from, SKILL_FILE);
    if (!deniedSync(skillFile, () => isRegularFile(presentAt(skillFile)))) {
      throw skillMissing(skillFile);
    }
  }
}

const pathsUnder = async (dir: string, below = ""): Promise<string[]> => {
  const entries = await readdir(join(dir, below), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(below, entry.name);
      return entry.isDirectory() ? [path, ...(await pathsUnder(dir, path))] : [path];
    }),
  );
  return nested.flat();
};

export async function hashOf(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const paths = (await pathsUnder(dir)).toSorted((a, b) => (a < b ? -1 : Number(a > b)));
  for (const path of paths) {
    const full = join(dir, path);
    const stats = await lstat(full);
    if (stats.isSymbolicLink()) {
      hash.update(`l\0${path}\0${await readlink(full)}\0`);
    } else if (stats.isFile()) {
      hash.update(`f\0${path}\0${stats.size}\0`);
      hash.update(await readFile(full));
    } else {
      hash.update(`${stats.isDirectory() ? "d" : "o"}\0${path}\0`);
    }
  }
  return hash.digest("hex");
}

const linkTargetOf = (link: string, copy: string): string =>
  relative(realpathLoose(dirname(link)), realpathLoose(copy));

export async function linksTo(at: string, copy: string): Promise<boolean> {
  const target = realpathOf(at);
  if (target !== null) return target === realpathOf(copy);
  const text = await readlink(at);
  if (isAbsolute(text)) return realpathLoose(text) === realpathLoose(copy);
  return text === linkTargetOf(at, copy);
}

export type Standing = "ours" | "changed" | "theirs";

async function standingOf(
  at: string,
  present: Present,
  claim: Claim | undefined,
): Promise<Standing> {
  if (claim === undefined) return "theirs";
  if (claim.kind !== "copy" && present.kind === "link") {
    return (await linksTo(at, claim.copy)) ? "ours" : "theirs";
  }
  if (claim.kind === "link" || present.kind !== "folder") return "theirs";
  return (await hashOf(at)) === claim.hash ? "ours" : "changed";
}

const standingIfThere = async (
  path: string,
  claim: Claim | undefined,
): Promise<Standing | null> => {
  const present = presentAt(path);
  return present === null ? null : standingOf(path, present, claim);
};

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

export const standingAt = (path: string, claim: Claim | undefined): Promise<Standing | null> =>
  deniedAsWriteDenied(path, () => standingIfThere(path, claim));

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const siblingName = (path: string, role: "new" | "old", id: string): string =>
  `.${basename(path)}-${role}-${id}`;

export const siblingOf = (path: string, role: "new" | "old"): string =>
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

export const clearStaged = (target: string): Promise<void> =>
  deniedAsWriteDenied(dirname(target), async () => removeAll(await siblingsOf(target, "new")));

const lastModifiedOf = async (paths: readonly string[]): Promise<string | undefined> => {
  const dated = await Promise.all(
    paths.map(async (path) => ({ path, mtime: (await lstat(path)).mtimeMs })),
  );
  return dated.toSorted((a, b) => b.mtime - a.mtime || (a.path < b.path ? 1 : -1))[0]?.path;
};

interface Restore {
  readonly aside: string;
  readonly path: string;
}

export interface Leftovers {
  readonly restore: readonly Restore[];
  readonly delete: readonly string[];
}

export const NO_LEFTOVERS: Leftovers = { restore: [], delete: [] };

const leftoversAt = async (target: string): Promise<Leftovers> => {
  const asides = await siblingsOf(target, "old");
  const aside = exists(target) ? undefined : await lastModifiedOf(asides);
  return {
    restore: aside === undefined ? [] : [{ aside, path: target }],
    delete: asides.filter((path) => path !== aside),
  };
};

export const leftoversOf = async (targets: readonly string[]): Promise<Leftovers> => {
  const found = await Promise.all(
    targets.map((target) => deniedAsWriteDenied(dirname(target), () => leftoversAt(target))),
  );
  return {
    restore: found.flatMap(({ restore }) => restore),
    delete: found.flatMap((leftovers) => leftovers.delete),
  };
};

export async function clearLeftovers(leftovers: Leftovers): Promise<void> {
  for (const { aside, path } of leftovers.restore) {
    await deniedAsWriteDenied(path, () => rename(aside, path));
  }
  for (const path of leftovers.delete) {
    await deniedAsWriteDenied(path, () => rm(path, { recursive: true, force: true }));
  }
}

const moveAside = async (path: string, backup: string): Promise<boolean> => {
  if (!exists(path)) return false;
  await rename(path, backup);
  return true;
};

export interface Swap {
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
  if (!(await moveAside(target, backup))) {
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

export const undoSwap = (target: string, { aside }: Swap): Promise<void> =>
  deniedAsWriteDenied(target, async () => {
    const placed = siblingOf(target, "new");
    await rename(target, placed);
    if (aside !== null) await rename(aside, target);
    await rm(placed, { recursive: true, force: true });
  });

export const discardAside = async (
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

const linkOrCopy = async (source: string, path: string, folder: string): Promise<boolean> => {
  const target = relative(folder, await realpath(source));
  const linked = !isAbsolute(target) && (await trySymlink(target, path));
  if (!linked) await cp(source, path, { recursive: true, dereference: true });
  return linked;
};

const COPYING = { recursive: true, dereference: true } as const;

export const placedHashOf = async (from: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-skill-"));
  try {
    await cp(from, join(dir, "skill"), COPYING);
    return await hashOf(join(dir, "skill"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

export interface PlacedCopy extends Swap {
  readonly hash: string;
}

export const placeCopy = (
  { from, copy }: SkillPlace,
  claim: Claim | undefined,
  cliName: string,
): Promise<PlacedCopy> =>
  staging(copy, async (staged) => {
    await cp(from, staged, COPYING);
    const hash = await hashOf(staged);
    return { ...(await swapIn(staged, copy, claim, cliName)), hash };
  });

export interface PlacedLink extends Swap {
  readonly link: RecordedLink;
}

export const placeLink = (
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

export type Removal = "removed" | "kept" | "gone";

export const removeOwned = (
  path: string,
  claim: Claim,
  log: (message: string) => void,
): Promise<Removal> =>
  deniedAsWriteDenied(path, async () => {
    const backup = siblingOf(path, "old");
    if (!(await moveAside(path, backup))) return "gone";
    if ((await standingAside(backup, path, claim)) === "ours") {
      await discardAside(backup, log);
      return "removed";
    }
    await rename(backup, path);
    return "kept";
  });
