import { homedir } from "node:os";
import type { Command } from "../index.ts";
import { type NpmRunner, npmBesideNode } from "./npm.ts";
import { readPackage, setupLineOf } from "./package.ts";
import { setupCommand } from "./setup.ts";
import { DEFAULT_LINKS, skillTargets } from "./skill.ts";
import { updateCommand } from "./update.ts";

export interface GlobalSetupOptions {
  /** The consumer's package root, holding its `package.json`. */
  packageDir: string;
  /** A folder relative to `packageDir` holding `SKILL.md`; its base name is the skill's name. */
  skill?: string;
  /** Where `setup` and `update` install from, when it differs from where the package publishes to. Default: `publishConfig.registry`. */
  registry?: string;
  /** Default: the npm beside the running Node. */
  npm?: NpmRunner;
  /** Default: the user's home directory. */
  home?: string;
  /** Folders that get a link to the skill; `~/` is the home. Default `["~/.claude/skills"]`. */
  links?: readonly string[];
}

export interface GlobalSetup {
  readonly setup: Command;
  readonly update: Command;
  /** The command that installs the CLI and its skill on a machine with nothing installed. */
  readonly setupLine: string;
}

/** The `setup` and `update` commands of a CLI installed globally by npm, with its skill. */
export function globalSetup(options: GlobalSetupOptions): GlobalSetup {
  const pkg = readPackage(options.packageDir, options.registry);
  const home = options.home ?? homedir();
  const setupLine = setupLineOf(pkg);
  const installer = {
    pkg,
    setupLine,
    npm: options.npm ?? npmBesideNode,
    skill: options.skill ? skillTargets(options.skill, home, options.links ?? DEFAULT_LINKS) : null,
  };
  return { setup: setupCommand(installer), update: updateCommand(installer), setupLine };
}
