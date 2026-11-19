import type { Command } from "@duyquangnvx/agentcli";
import { setupCommand } from "./setup.ts";

export interface GlobalSetupOptions {
  /** Where `setup` installs from, when it differs from where the package publishes to. Default: `publishConfig.registry`. */
  readonly registry?: string;
}

export interface GlobalSetup {
  readonly setup: Command;
}

/** The `setup` command of a CLI that npm installs globally, read from the `package.json` in `createCli`'s `packageDir`. */
export function globalSetup(options: GlobalSetupOptions = {}): GlobalSetup {
  return { setup: setupCommand({ registry: options.registry }) };
}
