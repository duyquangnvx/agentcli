import { cp, lstat, mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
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

/** Copies the skill to its target and points each link at that copy, replacing what was there. */
export async function placeSkill({ from, copy, links }: SkillPlan): Promise<void> {
  const skillFile = join(from, "SKILL.md");
  if (!(await deniedAsWriteDenied(() => exists(skillFile)))) throw skillMissing(skillFile);
  await deniedAsWriteDenied(() => replaceWithCopy(from, copy), copy);
  for (const link of links) await deniedAsWriteDenied(() => replaceWithLink(copy, link), link);
}
