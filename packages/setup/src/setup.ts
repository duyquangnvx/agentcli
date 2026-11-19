import { lstat, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { type CliInfo, type Command, configDir, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { declarationIssues } from "./declared.ts";
import {
  isDenied,
  notGlobalInstall,
  SETUP_ERRORS,
  skillInvalid,
  UPDATE_ONLY_ERRORS,
  writeDenied,
} from "./errors.ts";
import { globalDirOf, type NpmRun, npm, type PackageNpm, packageNpm } from "./npm.ts";
import { type Package, packageOf, readPackage, setupLineFor } from "./package.ts";
import { readRecord, recordPathIn, type SkillsRecord } from "./record.ts";
import { installedDeclaration, skillIssues } from "./skill-issues.ts";
import {
  assertLinkFolders,
  copyRootOf,
  homeOf,
  linkFoldersOf,
  placesOf,
  type SkillEnv,
} from "./skills.ts";
import { applySync, NO_SKILL_CHANGES, planSync, SkillChanges } from "./sync.ts";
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
    .refine(isAbsolute, "Must be an absolute path.")
    .optional()
    .describe(
      "Claude Code's config folder, an absolute path, whose skills folder links each Skill (default: ~/.claude)",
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
  readonly links?: readonly string[] | undefined;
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

interface SyncEnv extends SkillEnv {
  readonly XDG_CONFIG_HOME?: string | undefined;
}

interface Sync {
  readonly record: () => Promise<SkillsRecord | null>;
  readonly plan: (
    packageDir: string,
    skills: readonly string[],
    record: SkillsRecord | null,
  ) => Promise<SkillChanges>;
  /** Syncs the Skills the package installed in `installedDir` declares. */
  readonly installed: (
    installedDir: string,
    record: SkillsRecord | null,
    log: (message: string) => void,
  ) => Promise<SkillChanges>;
}

const syncFor = (cli: CliInfo, env: SyncEnv, links: SetupOptions["links"]): Sync => {
  const home = homeOf(env);
  const copyRoot = copyRootOf(home);
  const folders = linkFoldersOf(links, env, home);
  const recordPath = recordPathIn(
    configDir(cli, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }),
  );
  const plan: Sync["plan"] = async (packageDir, skills, record) => {
    await assertLinkFolders(folders, copyRoot);
    return planSync(placesOf(skills, packageDir, copyRoot, folders), record, cli.name);
  };
  return {
    record: () => readRecord(recordPath, cli.name, copyRoot),
    plan,
    installed: async (installedDir, record, log) => {
      const { skills, docs } = installedDeclaration(installedDir);
      const changes = await plan(installedDir, skills, record);
      const { version } = readPackage(installedDir);
      return applySync(changes, record, recordPath, { version, docs }, { cliName: cli.name, log });
    },
  };
};

/** The Skills `version` declares, read from the registry, which fail as SKILL_INVALID when they cannot install. */
const registrySkills = async (calls: PackageNpm, name: string, version: string) => {
  const skills = await calls.skillsOf(version);
  const issues = declarationIssues(skills);
  if (issues.length > 0) throw skillInvalid(issues, `${name}@${version} on the registry`);
  return skills;
};

const installPlanned = async (
  plan: z.infer<typeof Installed>,
  ctx: InstallContext,
): Promise<void> => {
  const pkg = packageOf(plan.package, plan.from, plan.registry);
  ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
  const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
  await calls.install(plan.latest);
};

const SetUp = Installed.extend({
  skills: SkillChanges.describe("The Skills setup adds, replaces, removes and keeps"),
});

export function setupCommand({ registry, links }: SetupOptions): Command {
  return defineCommand({
    description:
      "Install the latest version of this CLI globally, from its registry, and sync the Skills it declares.",
    effect: "write",
    input: z.object({}),
    output: SetUp,
    env: SetupEnv,
    errors: SETUP_ERRORS,
    uses: { npm },
    examples: [{ input: {} }],
    plan: async (_input, ctx) => {
      const pkg = runningPackage(ctx.cli, registry);
      const packageDir = runningDir(ctx.cli);
      const issues = skillIssues(packageDir);
      if (issues.length > 0) throw skillInvalid(issues, `This CLI's ${packageDir}`);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      const latest = await calls.latestVersion();
      const prefix = await calls.globalPrefix();
      const declared = await registrySkills(calls, pkg.name, latest);
      const sync = syncFor(ctx.cli, ctx.env, links);
      const skills = await sync.plan(globalDirOf(prefix, pkg.name), declared, await sync.record());
      return {
        package: pkg.name,
        from: pkg.version,
        latest,
        prefix,
        registry: pkg.registry,
        skills,
      };
    },
    apply: async (plan, ctx) => {
      await installPlanned(plan, ctx);
      const sync = syncFor(ctx.cli, ctx.env, links);
      const installedDir = globalDirOf(plan.prefix, plan.package);
      return { ...plan, skills: await sync.installed(installedDir, await sync.record(), ctx.log) };
    },
  });
}

const Updated = Installed.extend({
  latest: z.string().describe("The registry's latest version, which update installs when newer"),
  upToDate: z.boolean().describe("Whether the running version is the latest or newer"),
  skills: SkillChanges.describe("The Skills update adds, replaces, removes and keeps"),
});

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

export function updateCommand({ registry, links }: SetupOptions): Command {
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
      const upToDate = compareVersions(running, parseVersion(latest)) >= 0;
      const plan = { package: pkg.name, from: pkg.version, latest, prefix, registry: pkg.registry };
      const sync = syncFor(ctx.cli, ctx.env, links);
      const record = await sync.record();
      if (record === null || (upToDate && record.version === pkg.version)) {
        return { ...plan, upToDate, skills: NO_SKILL_CHANGES };
      }
      const declared = upToDate
        ? installedDeclaration(packageDir).skills
        : await registrySkills(calls, pkg.name, latest);
      const skills = await sync.plan(globalDirOf(prefix, pkg.name), declared, record);
      return { ...plan, upToDate, skills };
    },
    apply: async (plan, ctx) => {
      if (!plan.upToDate) await installPlanned(plan, ctx);
      const sync = syncFor(ctx.cli, ctx.env, links);
      const record = await sync.record();
      const installedDir = globalDirOf(plan.prefix, plan.package);
      if (record === null || record.version === readPackage(installedDir).version) {
        return { ...plan, skills: NO_SKILL_CHANGES };
      }
      return { ...plan, skills: await sync.installed(installedDir, record, ctx.log) };
    },
  });
}
