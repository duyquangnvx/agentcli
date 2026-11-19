import type { Command } from "@duyquangnvx/agentcli";
import { setupCommand, updateCommand } from "./setup.ts";
import { isLinkFolder } from "./skills.ts";

export interface GlobalSetupOptions {
  /** Where `setup` installs from, when it differs from where the package publishes to. Default: `publishConfig.registry`. */
  readonly registry?: string;
  /** The folders that get a link to each Skill's copy, each absolute or under `~/`. Default: `$CLAUDE_CONFIG_DIR/skills`, else `~/.claude/skills`. */
  readonly links?: readonly string[];
}

export interface GlobalSetup {
  readonly setup: Command;
  readonly update: Command;
}

/** The `setup` and `update` commands of a CLI that npm installs globally, read from the `package.json` in `createCli`'s `packageDir`. */
export function globalSetup({ registry, links }: GlobalSetupOptions = {}): GlobalSetup {
  const relative = links?.filter((folder) => !isLinkFolder(folder)) ?? [];
  if (relative.length > 0) {
    throw new Error(
      `globalSetup's links must be absolute or start with ~/, not ${relative.map((folder) => `"${folder}"`).join(", ")}.`,
    );
  }
  return { setup: setupCommand({ registry, links }), update: updateCommand({ registry, links }) };
}
