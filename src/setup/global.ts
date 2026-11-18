import { homedir } from "node:os";
import type { CliInfo, Command } from "../index.ts";
import { isWriteDenied, writeDenied } from "./errors.ts";
import { type NpmRunner, npmBesideNode } from "./npm.ts";
import { type Package, readPackage } from "./package.ts";
import { setupCommand } from "./setup.ts";
import { DEFAULT_LINKS } from "./skills.ts";
import { updateCommand } from "./update.ts";

export interface GlobalSetupOptions {
  /** Where `setup` and `update` install from, when it differs from where the package publishes to. Default: `publishConfig.registry`. */
  registry?: string;
  /** Default: the npm beside the running Node. */
  npm?: NpmRunner;
  /** Default: the user's home directory. */
  home?: string;
  /** Folders that get a link to each Skill; `~/` is the home. Default `["~/.claude/skills"]`. */
  links?: readonly string[];
}

export interface GlobalSetup {
  readonly setup: Command;
  readonly update: Command;
}

export interface Installer {
  readonly npm: NpmRunner;
  readonly home: string;
  readonly links: readonly string[];
  /** The running package, read from `ctx.cli.packageDir`. */
  packageOf(cli: CliInfo): Package;
}

/** The `setup` and `update` commands of a CLI installed globally by npm, with the Skills its `package.json` declares. */
export function globalSetup(options: GlobalSetupOptions = {}): GlobalSetup {
  const installer: Installer = {
    npm: options.npm ?? npmBesideNode,
    home: options.home ?? homedir(),
    links: options.links ?? DEFAULT_LINKS,
    packageOf: (cli) => {
      if (cli.packageDir === null) {
        throw new Error(
          `globalSetup's commands read the installed package: create "${cli.name}" with createCli's packageDir option.`,
        );
      }
      const { packageDir } = cli;
      try {
        return readPackage(packageDir, options.registry);
      } catch (error) {
        if (isWriteDenied(error)) throw writeDenied(error.path ?? packageDir, error);
        throw error;
      }
    },
  };
  return { setup: setupCommand(installer), update: updateCommand(installer) };
}
