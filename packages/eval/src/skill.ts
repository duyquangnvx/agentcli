import type { Dirent } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, posix, sep } from "node:path";
import { z } from "zod";

export const SKILL_NAME = "todo";
export const SKILL_FILE = "examples/todo/skills/todo/SKILL.md";
const SKILL_FOLDER = posix.join("skills", SKILL_NAME);
const SKILLS_FOLDER = ".claude/skills";
const DOCS = "docs";

const Declaration = z.looseObject({
  agentcli: z.looseObject({ docs: z.string().min(1).optional() }).optional(),
});

export interface SkillSource {
  readonly skill: string;
  readonly docs: string | null;
}

export type SkillChecked =
  | { readonly kind: "ok"; readonly source: SkillSource }
  | { readonly kind: "unsafe"; readonly reason: string };

const unsafe = (reason: string): SkillChecked => ({ kind: "unsafe", reason });

const within = (path: string, folder: string): boolean => path.startsWith(folder + sep);

const atOrAbove = (folder: string, path: string): boolean =>
  path === folder || within(path, folder);

const realOrNull = (path: string): Promise<string | null> =>
  realpath(path).catch((error: unknown) => {
    if (
      error instanceof Error &&
      "code" in error &&
      ["ENOENT", "ENOTDIR", "ELOOP"].includes(String(error.code))
    )
      return null;
    throw error;
  });

const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );

const outsideByName = (docs: string): boolean => {
  const normalized = posix.normalize(docs);
  return (
    docs.includes("\\") ||
    docs.includes("\0") ||
    posix.isAbsolute(docs) ||
    normalized === ".." ||
    normalized.startsWith("../")
  );
};

type Step = { readonly problem: string } | { readonly next: string | null };

/** Where the walk goes from one entry of `folder`: into a folder, nowhere, or a problem with a link. */
async function stepInto(
  example: string,
  folder: string,
  walk: readonly string[],
  entry: Dirent,
  name: string,
): Promise<Step> {
  const path = join(folder, entry.name);
  if (!entry.isSymbolicLink()) return { next: entry.isDirectory() ? path : null };
  const real = await realOrNull(path);
  if (real === null) return { problem: `${name} links to nothing` };
  if (!within(real, example)) return { problem: `${name} links outside the example` };
  if (!(await isFolder(real))) return { next: null };
  if (atOrAbove(real, folder) || walk.some((seen) => atOrAbove(real, seen)))
    return { problem: `${name} links to a folder holding it` };
  return { next: real };
}

/**
 * Walks `folder` (a real path), and returns why copying it with links followed would read outside `example` or never
 * end: a link leading outside, to nothing, or to a folder on its own walk.
 */
async function linkProblem(
  example: string,
  folder: string,
  shown: string,
  walk: readonly string[],
): Promise<string | null> {
  const entries: Dirent[] = await readdir(folder, { withFileTypes: true });
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const name = posix.join(shown, entry.name);
    const step = await stepInto(example, folder, walk, entry, name);
    if ("problem" in step) return step.problem;
    if (step.next === null) continue;
    const problem = await linkProblem(example, step.next, name, [...walk, step.next]);
    if (problem !== null) return problem;
  }
  return null;
}

type Docs = { readonly problem: string } | { readonly path: string | null };

async function docsFolder(root: string, docs: string | undefined): Promise<Docs> {
  if (docs === undefined) return { path: null };
  if (outsideByName(docs))
    return { problem: `its docs folder "${docs}" is not a folder inside the example` };
  const real = await realOrNull(join(root, docs));
  if (real === null || !(await isFolder(real)))
    return { problem: `its docs folder "${docs}" is not a folder` };
  if (!within(real, root))
    return {
      problem: `its docs folder "${docs}" is not a folder inside the example after following links`,
    };
  return { path: real };
}

/**
 * Checks the Skill beside `example` (the example's entry point) and the docs folder its package declares, by the
 * setup package's rules: both folders inside the example, and every link in them leading inside it too.
 */
export async function checkSkill(example: string): Promise<SkillChecked> {
  const root = await realpath(dirname(example));
  const linkedPath = join(root, SKILL_FOLDER);
  if ((await lstat(linkedPath)).isSymbolicLink()) return unsafe(`its ${SKILL_FOLDER} is a link`);
  const skillPath = await realpath(linkedPath);
  if (!within(skillPath, root))
    return unsafe(`its ${SKILL_FOLDER} is not a folder inside the example after following links`);
  const declared = Declaration.parse(
    JSON.parse(await readFile(join(root, "package.json"), "utf8")),
  );
  const docs = declared.agentcli?.docs;
  const docsFound = await docsFolder(root, docs);
  if ("problem" in docsFound) return unsafe(docsFound.problem);
  const docsPath = docsFound.path;
  const folders = [
    { path: skillPath, shown: SKILL_FOLDER },
    ...(docsPath === null || docs === undefined
      ? []
      : [{ path: docsPath, shown: posix.normalize(docs) }]),
  ];
  for (const { path, shown } of folders) {
    const problem = await linkProblem(root, path, shown, [path]);
    if (problem !== null) return unsafe(problem);
  }
  return { kind: "ok", source: { skill: skillPath, docs: docsPath } };
}

/** Installs a checked Skill as a project Skill of `work`, its docs copied in as `docs/`, where setup links them. */
export async function installSkill(source: SkillSource, work: string): Promise<void> {
  const target = join(work, SKILLS_FOLDER, SKILL_NAME);
  await mkdir(dirname(target), { recursive: true });
  await cp(source.skill, target, { recursive: true, dereference: true });
  if (source.docs !== null) {
    await cp(source.docs, join(target, DOCS), { recursive: true, dereference: true });
  }
}
