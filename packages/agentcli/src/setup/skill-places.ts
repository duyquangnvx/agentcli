import { isAbsolute, join, normalize, resolve } from "node:path";

import { homeFolder } from "../internal/home.ts";
import { skillNameOf } from "./declared.ts";
import {
  claudeConfigInCopies,
  claudeConfigNotFolder,
  claudeConfigUnresolvable,
  deniedSync,
  folderInTheWay,
  skillMissing,
} from "./errors.ts";
import {
  type BlockedWhy,
  inTheWayOf,
  isRegularFile,
  isWithin,
  presentAt,
  realpathLoose,
  type WhatIsAt,
  whatIsAt,
} from "./what-is-at.ts";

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
