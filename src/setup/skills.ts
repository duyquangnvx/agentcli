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
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { deniedAsWriteDenied, skillMissing } from "./errors.ts";

export const CLAUDE_CONFIG_DIR: z.ZodOptional<z.ZodString> = z
  .string()
  .optional()
  .describe(
    "Claude Code's config folder; each Skill is linked in its skills folder. Default ~/.claude.",
  );

export const linkFoldersOf = (
  links: readonly string[] | undefined,
  env: { readonly CLAUDE_CONFIG_DIR?: string | undefined },
): readonly string[] => {
  if (links) return links;
  const { CLAUDE_CONFIG_DIR } = env;
  return [CLAUDE_CONFIG_DIR ? join(CLAUDE_CONFIG_DIR, "skills") : "~/.claude/skills"];
};

export interface SkillPlan {
  name: string;
  from: string;
  copy: string;
  links: string[];
}

const expandHome = (folder: string, home: string): string => {
  if (folder === "~") return home;
  if (folder.startsWith("~/")) return join(home, folder.slice(2));
  if (isAbsolute(folder)) return folder;
  throw new Error(`A skill link folder must be absolute or start with ~/, not "${folder}".`);
};

/** Where each Skill, a folder relative to `packageDir`, is copied and linked. */
export const skillPlans = (
  skills: readonly string[],
  packageDir: string,
  home: string,
  links: readonly string[],
): SkillPlan[] =>
  skills.map((path) => {
    const name = basename(path);
    return {
      name,
      from: join(packageDir, path),
      copy: join(home, ".agents", "skills", name),
      links: links.map((folder) => join(expandHome(folder, home), name)),
    };
  });

export const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

const DOCS = "docs";

/** Links `skill/docs` to `docs` by a path relative to `copy`, where `skill` will be moved, or copies `docs` where a link fails. */
const placeDocs = async (docs: string, skill: string, copy: string): Promise<void> => {
  const target = join(skill, DOCS);
  try {
    await symlink(relative(copy, docs), target, "dir");
  } catch {
    await cp(docs, target, { recursive: true });
  }
};

const replaceWithCopy = async (from: string, to: string, docs: string | null): Promise<void> => {
  await mkdir(dirname(to), { recursive: true });
  const staging = await mkdtemp(join(dirname(to), `.${basename(to)}-`));
  try {
    await cp(from, join(staging, "skill"), { recursive: true });
    if (docs !== null) await placeDocs(docs, join(staging, "skill"), to);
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

/** Copies the skill to its target with `docs` reaching the package's docs folder, and points each link at that copy, replacing what was there. */
export async function placeSkill(
  { from, copy, links }: SkillPlan,
  docs: string | null,
): Promise<void> {
  const skillFile = join(from, "SKILL.md");
  if (!(await deniedAsWriteDenied(() => exists(skillFile)))) throw skillMissing(skillFile);
  await deniedAsWriteDenied(() => replaceWithCopy(from, copy, docs), copy);
  for (const link of links) await deniedAsWriteDenied(() => replaceWithLink(copy, link), link);
}

const isDocs = (path: string): boolean => path === DOCS || path.startsWith(`${DOCS}${sep}`);

/** A digest of every file's path and content, and every symlink's target, under the Skill folder `dir`, except the `docs` a sync writes. */
export async function hashOf(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const paths = entries
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .filter((path) => !isDocs(path))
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

/** A recorded path is ours to delete while a copy holds what was written, and a link still points at its copy. */
export const isUnchanged = async (
  path: string,
  { copy, hash }: { copy: string; hash: string },
): Promise<boolean> => {
  if (path !== copy && (await pointsAt(path, copy))) return true;
  const stats = await lstat(path);
  return stats.isDirectory() && (await hashOf(path)) === hash;
};
