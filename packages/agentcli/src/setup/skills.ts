import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";

import { homeFolder } from "../internal/home.ts";
import { skillNameOf } from "./declared.ts";
import {
  claudeConfigInCopies,
  claudeConfigNotFolder,
  claudeConfigUnresolvable,
  deniedAsWriteDenied,
  deniedSync,
  folderInTheWay,
  skillMissing,
} from "./errors.ts";
import { inTheWayOf, isWithin, realpathLoose } from "./paths.ts";
import {
  type BlockedWhy,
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

export const standingIfThere = async (
  path: string,
  claim: Claim | undefined,
): Promise<Standing | null> => {
  const present = presentAt(path);
  return present === null ? null : standingOf(path, present, claim);
};

export const standingAt = (path: string, claim: Claim | undefined): Promise<Standing | null> =>
  deniedAsWriteDenied(path, () => standingIfThere(path, claim));
