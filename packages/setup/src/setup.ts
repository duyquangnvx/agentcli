import { type CliInfo, type Command, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { SETUP_ERRORS } from "./errors.ts";
import { npm, packageNpm } from "./npm.ts";
import { type Package, packageOf, readPackage } from "./package.ts";

const SetupEnv = z.object({
  HOME: z
    .string()
    .optional()
    .describe("The home folder Skills install under (default: the user's)"),
  XDG_CONFIG_HOME: z
    .string()
    .optional()
    .describe("Where the CLI's config folder is (default: ~/.config)"),
  CLAUDE_CONFIG_DIR: z
    .string()
    .optional()
    .describe(
      "Claude Code's config folder, whose skills folder links each Skill (default: ~/.claude)",
    ),
});

const Installed = z.object({
  package: z.string().describe("The npm package"),
  from: z.string().describe("The running version"),
  latest: z.string().describe("The registry's latest version, which setup installs"),
  prefix: z.string().describe("npm's global prefix, where it installs"),
  registry: z
    .string()
    .nullable()
    .describe("The registry it installs from; null for the one npm is configured with"),
});

export interface SetupOptions {
  readonly registry?: string | undefined;
}

const runningPackage = (cli: CliInfo, registry: string | undefined): Package => {
  if (cli.packageDir === null) {
    throw new Error(
      `globalSetup's commands read the installed package: create "${cli.name}" with createCli's packageDir option.`,
    );
  }
  return readPackage(cli.packageDir, registry);
};

export function setupCommand({ registry }: SetupOptions): Command {
  return defineCommand({
    description: "Install the latest version of this CLI globally, from its registry.",
    effect: "write",
    input: z.object({}),
    output: Installed,
    env: SetupEnv,
    errors: SETUP_ERRORS,
    uses: { npm },
    examples: [{ input: {} }],
    plan: async (_input, ctx) => {
      const pkg = runningPackage(ctx.cli, registry);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      const latest = await calls.latestVersion();
      const prefix = await calls.globalPrefix();
      return { package: pkg.name, from: pkg.version, latest, prefix, registry: pkg.registry };
    },
    apply: async (plan, ctx) => {
      const pkg = packageOf(plan.package, plan.from, plan.registry);
      ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      await calls.install(plan.latest, plan.prefix);
      return plan;
    },
  });
}
