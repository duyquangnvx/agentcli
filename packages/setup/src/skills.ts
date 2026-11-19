import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { deniedAsWriteDenied, skillMissing } from "./errors.ts";
import type { RecordedSkill } from "./record.ts";

/** Where one declared Skill comes from and where a sync puts it. */
export interface SkillPlace {
  readonly name: string;
  readonly from: string;
  readonly copy: string;
  readonly links: readonly string[];
}

export interface SkillEnv {
  readonly HOME?: string | undefined;
  readonly CLAUDE_CONFIG_DIR?: string | undefined;
}

export const homeOf = (env: SkillEnv): string => env.HOME || homedir();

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

/** Where each Skill, a folder relative to `packageDir`, is copied and linked. */
export const placesOf = (
  skills: readonly string[],
  packageDir: string,
  home: string,
  linkFolders: readonly string[],
): SkillPlace[] =>
  skills.map((path) => {
    const name = basename(path);
    return {
      name,
      from: join(packageDir, path),
      copy: join(home, ".agents", "skills", name),
      links: linkFolders.map((folder) => join(folder, name)),
    };
  });

export const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
};

const isFile = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isFile();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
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

const replaceWithCopy = async (from: string, to: string): Promise<void> => {
  await mkdir(dirname(to), { recursive: true });
  const staging = await mkdtemp(join(dirname(to), `.${basename(to)}-`));
  try {
    await cp(from, join(staging, "skill"), { recursive: true });
    await rm(to, { recursive: true, force: true });
    await rename(join(staging, "skill"), to);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
};

const replaceWithLink = async (copy: string, link: string): Promise<void> => {
  await rm(link, { recursive: true, force: true });
  await mkdir(dirname(link), { recursive: true });
  try {
    await symlink(relative(dirname(link), copy), link, "dir");
  } catch {
    await cp(copy, link, { recursive: true });
  }
};

/** Copies the Skill to its copy path, swapped in once complete, and points each link at that copy. */
export async function placeSkill({ from, copy, links }: SkillPlace): Promise<void> {
  await deniedAsWriteDenied(copy, () => replaceWithCopy(from, copy));
  for (const link of links) await deniedAsWriteDenied(link, () => replaceWithLink(copy, link));
}

/** A digest of every path, file content and symlink target under the folder `dir`. */
export async function hashOf(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const paths = entries
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort((a, b) => (a < b ? -1 : Number(a > b)));
  for (const path of paths) {
    const stats = await lstat(join(dir, path));
    hash.update(`${path}\0`);
    if (stats.isSymbolicLink()) hash.update(`-> ${await readlink(join(dir, path))}\0`);
    else if (stats.isFile()) hash.update(`${stats.size}\0`).update(await readFile(join(dir, path)));
  }
  return hash.digest("hex");
}

const pointsAt = async (link: string, copy: string): Promise<boolean> =>
  (await lstat(link)).isSymbolicLink() && resolve(dirname(link), await readlink(link)) === copy;

/** A recorded path is the sync's to delete while it is a link to its copy, or a folder holding what the sync wrote. */
export const isUnchanged = async (
  path: string,
  { copy, hash }: RecordedSkill,
): Promise<boolean> => {
  if (path !== copy && (await pointsAt(path, copy))) return true;
  const stats = await lstat(path);
  return stats.isDirectory() && (await hashOf(path)) === hash;
};
