import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { skillNameOf } from "./declared.ts";
import {
  deniedAsWriteDenied,
  errnoOf,
  isNothingThere,
  skillConflict,
  skillMissing,
} from "./errors.ts";
import { isWithin, realpathLoose } from "./paths.ts";
import type { RecordedLink } from "./record.ts";

/** Where one declared Skill comes from and where a sync puts it. */
export interface SkillPlace {
  readonly name: string;
  readonly from: string;
  readonly copy: string;
  readonly links: readonly string[];
}

/** What the record says a sync wrote at a path: a copy or link-folder copy holding `hash`, or a symlink to `copy`. */
export type Claim =
  | { readonly kind: "copy"; readonly hash: string }
  | { readonly kind: "link"; readonly copy: string }
  | { readonly kind: "linkCopy"; readonly hash: string };

export interface SkillEnv {
  readonly HOME?: string | undefined;
  readonly CLAUDE_CONFIG_DIR?: string | undefined;
}

export const homeOf = (env: SkillEnv): string => env.HOME || homedir();

export const copyRootOf = (home: string): string => join(home, ".agents", "skills");

const HOME_PREFIX = "~/";

export const isLinkFolder = (folder: string): boolean =>
  folder === "~" || folder.startsWith(HOME_PREFIX) || isAbsolute(folder);

const expandHome = (folder: string, home: string): string => {
  if (folder === "~") return home;
  if (folder.startsWith(HOME_PREFIX)) return join(home, folder.slice(HOME_PREFIX.length));
  return folder;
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

/** Fails when a links folder really is the copy root or lies inside it, where its links would replace the copies, or is the same folder as another. */
export async function assertLinkFolders(
  folders: readonly string[],
  copyRoot: string,
): Promise<void> {
  const realRoot = await deniedAsWriteDenied(copyRoot, () => realpathLoose(copyRoot));
  const seen = new Map<string, string>();
  for (const folder of folders) {
    const real = await deniedAsWriteDenied(folder, () => realpathLoose(folder));
    if (isWithin(real, realRoot)) {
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

/** Where each Skill, a folder relative to `packageDir` with a valid name, is copied and linked. */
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
      links: linkFolders.map((folder) => join(folder, name)),
    };
  });

export const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNothingThere(error)) return false;
    throw error;
  }
};

const isFile = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isFile();
  } catch (error) {
    if (isNothingThere(error)) return false;
    throw error;
  }
};

const SKILL_FILE = "SKILL.md";

/** Fails as SKILL_MISSING when any of `skills` lacks its SKILL.md, before a sync changes anything. */
export async function assertShipped(skills: readonly SkillPlace[]): Promise<void> {
  for (const { from } of skills) {
    const skillFile = join(from, SKILL_FILE);
    if (!(await deniedAsWriteDenied(skillFile, () => isFile(skillFile)))) {
      throw skillMissing(skillFile);
    }
  }
}

/** A digest of every entry under the folder `dir`: its type and path, a file's size and content, a symlink's target. */
export async function hashOf(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const paths = entries
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort((a, b) => (a < b ? -1 : Number(a > b)));
  for (const path of paths) {
    const full = join(dir, path);
    const stats = await lstat(full);
    if (stats.isSymbolicLink()) {
      hash.update(`l\0${path}\0${await readlink(full)}\0`);
    } else if (stats.isFile()) {
      hash.update(`f\0${path}\0${stats.size}\0`);
      for await (const chunk of createReadStream(full)) hash.update(chunk);
    } else {
      hash.update(`${stats.isDirectory() ? "d" : "o"}\0${path}\0`);
    }
  }
  return hash.digest("hex");
}

const realpathOrNull = async (path: string): Promise<string | null> => {
  try {
    return await realpath(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

/** Whether the entry at `at`, in the folder where it belongs, is what `claim` says the sync wrote there. */
async function holds(at: string, claim: Claim): Promise<boolean> {
  const stats = await lstat(at);
  if (claim.kind === "link") {
    if (!stats.isSymbolicLink()) return false;
    const target = await realpathOrNull(at);
    return target !== null && target === (await realpathOrNull(claim.copy));
  }
  return stats.isDirectory() && (await hashOf(at)) === claim.hash;
}

/** Whether the entry moved aside to `backup` is what `claim` says; a failing check puts it back at `path` first. */
const holdsAside = async (
  backup: string,
  path: string,
  claim: Claim | undefined,
): Promise<boolean> => {
  try {
    return claim !== undefined && (await holds(backup, claim));
  } catch (error) {
    await rename(backup, path);
    throw error;
  }
};

/** Whether `path` is absent, or holds what `claim` says the sync wrote there. */
export const isOurs = (path: string, claim: Claim | undefined): Promise<boolean> =>
  deniedAsWriteDenied(path, async () => {
    if (!(await exists(path))) return true;
    return claim !== undefined && (await holds(path, claim));
  });

/** Whether a recorded `path` still holds what the sync wrote, so a removal may delete it. */
export const isUnchanged = (path: string, claim: Claim): Promise<boolean> =>
  deniedAsWriteDenied(path, () => holds(path, claim));

const siblingPrefix = (path: string, role: "new" | "old"): string => `.${basename(path)}-${role}-`;

const siblingOf = (path: string, role: "new" | "old"): string =>
  join(dirname(path), `${siblingPrefix(path, role)}${randomUUID()}`);

const entriesOf = async (folder: string): Promise<readonly string[]> => {
  try {
    return await readdir(folder);
  } catch (error) {
    if (isNothingThere(error)) return [];
    throw error;
  }
};

/** Deletes what an interrupted sync staged beside `target`, which only a sync makes; what it moved aside is left for the Operator. */
export const clearStaged = (target: string): Promise<void> =>
  deniedAsWriteDenied(dirname(target), async () => {
    const prefix = siblingPrefix(target, "new");
    for (const entry of await entriesOf(dirname(target))) {
      if (entry.startsWith(prefix)) {
        await rm(join(dirname(target), entry), { recursive: true, force: true });
      }
    }
  });

/** Moves what is at `path` to `backup`; false when nothing is there. */
const moveAside = async (path: string, backup: string): Promise<boolean> => {
  try {
    await rename(path, backup);
    return true;
  } catch (error) {
    if (isNothingThere(error)) return false;
    throw error;
  }
};

/** Puts `staged` at `target`. Whatever is there is moved aside first and deleted only once it proves to be what `claim` says the sync wrote; otherwise it is put back and the sync fails as SKILL_CONFLICT. */
async function swapIn(
  staged: string,
  target: string,
  claim: Claim | undefined,
  cliName: string,
): Promise<void> {
  const backup = siblingOf(target, "old");
  const moved = await moveAside(target, backup);
  if (moved && !(await holdsAside(backup, target, claim))) {
    await rename(backup, target);
    throw skillConflict(target, cliName);
  }
  try {
    await rename(staged, target);
  } catch (error) {
    if (moved) await rename(backup, target);
    throw error;
  }
  if (moved) await rm(backup, { recursive: true, force: true });
}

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

/** Makes `path`, which will lie in the real folder `folder`, a symlink to `source` by a relative path, or a copy of `source` where a relative symlink cannot be made; true when it linked. */
const linkOrCopy = async (source: string, path: string, folder: string): Promise<boolean> => {
  const target = relative(folder, await realpath(source));
  const linked = !isAbsolute(target) && (await trySymlink(target, path));
  if (!linked) await cp(source, path, { recursive: true, dereference: true });
  return linked;
};

const DOCS = "docs";

/** Copies the Skill, with every symlink in it replaced by what it points to and `docs` reaching the package's docs folder, to its copy path through a staged sibling, and returns the hash of what it staged. */
export const placeCopy = (
  { from, copy }: SkillPlace,
  docs: string | null,
  claim: Claim | undefined,
  cliName: string,
): Promise<string> =>
  staging(copy, async (staged) => {
    await cp(from, staged, { recursive: true, dereference: true });
    if (docs !== null) {
      const realCopy = join(await realpath(dirname(copy)), basename(copy));
      await linkOrCopy(docs, join(staged, DOCS), realCopy);
    }
    const hash = await hashOf(staged);
    await swapIn(staged, copy, claim, cliName);
    return hash;
  });

/** Links `link` to `copy` by a path relative to where the links folder really is, or copies `copy`, its `docs` included as files, where a relative symlink cannot be made. */
export const placeLink = (
  copy: string,
  link: string,
  claim: Claim | undefined,
  cliName: string,
): Promise<RecordedLink> =>
  staging(link, async (staged) => {
    const linked = await linkOrCopy(copy, staged, await realpath(dirname(link)));
    const hash = linked ? null : await hashOf(staged);
    await swapIn(staged, link, claim, cliName);
    return { path: link, hash };
  });

export type Removal = "removed" | "kept" | "gone";

/** Deletes `path` once it proves, moved aside, to be what `claim` says the sync wrote; otherwise puts it back as kept. */
export const removeOwned = (path: string, claim: Claim): Promise<Removal> =>
  deniedAsWriteDenied(path, async () => {
    const backup = siblingOf(path, "old");
    if (!(await moveAside(path, backup))) return "gone";
    if (await holdsAside(backup, path, claim)) {
      await rm(backup, { recursive: true, force: true });
      return "removed";
    }
    await rename(backup, path);
    return "kept";
  });
