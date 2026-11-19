import { lstat, stat } from "node:fs/promises";
import { type CliInfo, type Command, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import {
  isDenied,
  notGlobalInstall,
  SETUP_ERRORS,
  UPDATE_ONLY_ERRORS,
  writeDenied,
} from "./errors.ts";
import { globalDirOf, type NpmRun, npm, packageNpm } from "./npm.ts";
import { type Package, packageOf, readPackage, setupLineFor } from "./package.ts";
import { compareVersions, parseVersion } from "./version.ts";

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

const runningDir = (cli: CliInfo): string => {
  if (cli.packageDir === null) {
    throw new Error(
      `globalSetup's commands read the installed package: create "${cli.name}" with createCli's packageDir option.`,
    );
  }
  return cli.packageDir;
};

const runningPackage = (cli: CliInfo, registry: string | undefined): Package =>
  readPackage(runningDir(cli), registry);

interface InstallContext {
  readonly npm: NpmRun;
  readonly signal: AbortSignal;
  readonly cli: CliInfo;
  readonly log: (message: string) => void;
}

const installPlanned = async (
  plan: z.infer<typeof Installed>,
  ctx: InstallContext,
): Promise<void> => {
  const pkg = packageOf(plan.package, plan.from, plan.registry);
  ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
  const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
  await calls.install(plan.latest);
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
      await installPlanned(plan, ctx);
      return plan;
    },
  });
}

const SkillChanges = z.object({
  add: z.array(z.never()),
  replace: z.array(z.never()),
  remove: z.array(z.never()),
  kept: z.array(z.never()),
});

const Updated = Installed.extend({
  latest: z.string().describe("The registry's latest version, which update installs when newer"),
  upToDate: z.boolean().describe("Whether the running version is the latest or newer"),
  skills: SkillChanges.describe("The Skills update adds, replaces, removes and keeps"),
});

const NO_SKILL_CHANGES = { add: [], replace: [], remove: [], kept: [] };

const NO_DIRECTORY_THERE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

const isNoDirectoryThere = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  NO_DIRECTORY_THERE.has(error.code);

const isRealDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if (isNoDirectoryThere(error)) return false;
    if (isDenied(error)) throw writeDenied(path);
    throw error;
  }
};

const isSameDirectory = async (a: string, b: string): Promise<boolean> => {
  const [left, right] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
  return left.dev === right.dev && left.ino === right.ino;
};

const isGlobalInstall = async (packageDir: string, globalDir: string): Promise<boolean> =>
  (await isRealDirectory(globalDir)) && (await isSameDirectory(globalDir, packageDir));

export function updateCommand({ registry }: SetupOptions): Command {
  return defineCommand({
    description: "Upgrade this global install to its latest version.",
    effect: "write",
    input: z.object({}),
    output: Updated,
    env: SetupEnv,
    errors: { ...SETUP_ERRORS, ...UPDATE_ONLY_ERRORS },
    uses: { npm },
    examples: [{ input: {} }],
    plan: async (_input, ctx) => {
      const pkg = runningPackage(ctx.cli, registry);
      const running = parseVersion(pkg.version);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      const prefix = await calls.globalPrefix();
      const packageDir = runningDir(ctx.cli);
      if (!(await isGlobalInstall(packageDir, globalDirOf(prefix, pkg.name)))) {
        throw notGlobalInstall(pkg.name, packageDir, setupLineFor(pkg));
      }
      const latest = await calls.latestVersion();
      return {
        package: pkg.name,
        from: pkg.version,
        latest,
        prefix,
        registry: pkg.registry,
        upToDate: compareVersions(running, parseVersion(latest)) >= 0,
        skills: NO_SKILL_CHANGES,
      };
    },
    apply: async (plan, ctx) => {
      if (!plan.upToDate) await installPlanned(plan, ctx);
      return plan;
    },
  });
}
