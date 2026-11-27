import { lstat, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { z } from "zod";

import { type CliInfo, type Command, ConfigDirEnv, configDir, defineCommand } from "../index.ts";
import { backupRootIn } from "./adopt.ts";
import { declaredSkillIssues, skillNameOf } from "./declared.ts";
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
import { installedSkills, skillIssues } from "./skill-issues.ts";
import {
  assertLinkFolders,
  clearLeftovers,
  copyRootOf,
  homeOf,
  type Leftovers,
  linkFoldersFrom,
  linkFoldersOf,
  placesOf,
  type SkillEnv,
} from "./skills.ts";
import {
  anyAdoptable,
  applySync,
  leftoversIn,
  NO_SKILL_CHANGES,
  type InstalledFrom,
  planSync,
  type ProvenCopies,
  provenCopiesOf,
  type Resume,
  SkillChanges,
} from "./sync.ts";
import { compareVersions, parseVersion } from "./version.ts";

const SetupEnv = ConfigDirEnv.extend({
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

type Declared = () => Promise<readonly string[]>;

const once = <T>(make: () => Promise<T>): (() => Promise<T>) => {
  let made: Promise<T> | undefined;
  return () => (made ??= make());
};

interface Sync {
  readonly record: () => Promise<SkillsRecord | null>;
  readonly assertFolders: () => Promise<void>;
  readonly leftovers: (record: SkillsRecord | null) => Promise<Leftovers>;
  readonly clear: () => Promise<Leftovers>;
  readonly plan: (
    packageDir: string,
    declared: Declared,
    record: SkillsRecord | null,
  ) => Promise<SkillChanges>;
  readonly judge: (packageDir: string, skills: readonly string[]) => Promise<void>;
  readonly adopts: (packageDir: string, skills: readonly string[]) => Promise<boolean>;
  readonly provenCopies: (installedDir: string, declared: Declared) => Promise<ProvenCopies>;
  readonly installed: (
    installedDir: string,
    cleared: Leftovers,
    proven: ProvenCopies,
    log: (message: string) => void,
  ) => Promise<SkillChanges>;
}

const syncFor = (cli: CliInfo, env: SyncEnv, links: SetupOptions["links"]): Sync => {
  const home = homeOf(env);
  const copyRoot = copyRootOf(home);
  const folders = linkFoldersOf(links, env, home);
  const config = configDir(cli, { HOME: home, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
  const recordPath = recordPathIn(config);
  const backupRoot = backupRootIn(config);
  const record = () => readRecord(recordPath, cli.name, copyRoot);
  const assertFolders = () =>
    assertLinkFolders(folders, copyRoot, linkFoldersFrom(links), cli.name);
  const planned = async (
    packageDir: string,
    skills: readonly string[],
    recorded: SkillsRecord | null,
    resume: Resume = { kind: "check", installedFrom: installedFromIn(packageDir) },
  ): Promise<SkillChanges> => {
    await assertFolders();
    return planSync(placesOf(skills, packageDir, copyRoot, folders), recorded, {
      cliName: cli.name,
      backupRoot,
      resume,
    });
  };
  return {
    record,
    assertFolders,
    leftovers: leftoversIn,
    clear: async () => {
      const leftovers = await leftoversIn(await record());
      await clearLeftovers(leftovers);
      return leftovers;
    },
    plan: async (packageDir, declared, recorded) => {
      const leftovers = await leftoversIn(recorded);
      await assertFolders();
      if (anyLeftovers(leftovers)) return { ...NO_SKILL_CHANGES, leftovers, deferred: true };
      return { ...(await planned(packageDir, await declared(), recorded)), leftovers };
    },
    judge: async (packageDir, skills) => {
      await planned(packageDir, skills, await record());
    },
    adopts: (packageDir, skills) => anyAdoptable(placesOf(skills, packageDir, copyRoot, folders)),
    provenCopies: async (installedDir, declared) =>
      provenCopiesOf(await record(), folders, {
        cliName: cli.name,
        installedFrom: installedFromIn(installedDir),
        declared: async () =>
          new Set(
            placesOf(await declared(), installedDir, copyRoot, folders).map(({ name }) => name),
          ),
      }),
    installed: async (installedDir, cleared, proven, log) => {
      const recorded = await record();
      const skills = installedSkills(installedDir);
      const changes = await planned(installedDir, skills, recorded, {
        kind: "proven",
        copies: proven,
      });
      const { version } = readPackage(installedDir);
      const synced = await applySync(changes, recorded, recordPath, version, {
        cliName: cli.name,
        log,
        proven,
      });
      return { ...synced, leftovers: cleared };
    },
  };
};

const installedFromIn =
  (packageDir: string): InstalledFrom =>
  (name) => {
    const path = installedSkills(packageDir).find((skill) => skillNameOf(skill) === name);
    return path === undefined ? null : join(packageDir, path);
  };

const NOTHING_PROVEN: ProvenCopies = new Map();

const anyLeftovers = ({ restore, delete: deleted }: Leftovers): boolean =>
  restore.length > 0 || deleted.length > 0;

const registrySkills = async (calls: PackageNpm, name: string, version: string) => {
  const skills = await calls.skillsOf(version);
  const issues = declaredSkillIssues(skills);
  if (issues.length > 0) throw skillInvalid(issues, `${name}@${version} on the registry`);
  return skills;
};

const assertRunningSkills = (cli: CliInfo): void => {
  const packageDir = runningDir(cli);
  const issues = skillIssues(packageDir);
  if (issues.length > 0) throw skillInvalid(issues, `This CLI's ${packageDir}`);
};

const plannedNpm = (plan: z.infer<typeof Installed>, ctx: InstallContext): PackageNpm =>
  packageNpm({
    run: ctx.npm,
    pkg: packageOf(plan.package, plan.from, plan.registry),
    signal: ctx.signal,
    cliName: ctx.cli.name,
  });

const installPlanned = async (
  plan: z.infer<typeof Installed>,
  ctx: InstallContext,
): Promise<void> => {
  ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
  await plannedNpm(plan, ctx).install(plan.latest);
};

const SetUp = Installed.extend({
  skills: SkillChanges.describe("The Skills setup adds, adopts, replaces, removes and keeps"),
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
    plan: async (_input, ctx) => {
      const pkg = runningPackage(ctx.cli, registry);
      const sync = syncFor(ctx.cli, ctx.env, links);
      const record = await sync.record();
      if (!anyLeftovers(await sync.leftovers(record))) assertRunningSkills(ctx.cli);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      const latest = await calls.latestVersion();
      const prefix = await calls.globalPrefix();
      const declared = () => registrySkills(calls, pkg.name, latest);
      const skills = await sync.plan(globalDirOf(prefix, pkg.name), declared, record);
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
      const sync = syncFor(ctx.cli, ctx.env, links);
      const cleared = await sync.clear();
      const installedDir = globalDirOf(plan.prefix, plan.package);
      const declared = once(() => registrySkills(plannedNpm(plan, ctx), plan.package, plan.latest));
      if (anyLeftovers(cleared)) {
        assertRunningSkills(ctx.cli);
        await sync.judge(installedDir, await declared());
      }
      const proven = await sync.provenCopies(installedDir, declared);
      await installPlanned(plan, ctx);
      return { ...plan, skills: await sync.installed(installedDir, cleared, proven, ctx.log) };
    },
  });
}

const Updated = Installed.extend({
  latest: z.string().describe("The registry's latest version, which update installs when newer"),
  upToDate: z.boolean().describe("Whether the running version is the latest or newer"),
  skills: SkillChanges.describe("The Skills update adds, adopts, replaces, removes and keeps"),
  changelog: z
    .string()
    .nullable()
    .describe(
      "The changelog of the version now installed, absolute; null when it declares none, and with --dry-run",
    ),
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
      const leftovers = await sync.leftovers(record);
      const skillsLeft = { ...NO_SKILL_CHANGES, leftovers, deferred: anyLeftovers(leftovers) };
      const unchanged = { ...plan, upToDate, skills: skillsLeft, changelog: null };
      if (anyLeftovers(leftovers)) await sync.assertFolders();
      if (record !== null && upToDate && record.version === pkg.version) return unchanged;
      if (anyLeftovers(leftovers)) return unchanged;
      const declared = upToDate
        ? installedSkills(packageDir)
        : await registrySkills(calls, pkg.name, latest);
      if (declared.length > 0) await sync.assertFolders();
      const globalDir = globalDirOf(prefix, pkg.name);
      if (record === null && !(await sync.adopts(globalDir, declared))) return unchanged;
      const skills = await sync.plan(globalDir, async () => declared, record);
      return { ...plan, upToDate, skills, changelog: null };
    },
    apply: async (plan, ctx) => {
      const sync = syncFor(ctx.cli, ctx.env, links);
      const cleared = await sync.clear();
      const installedDir = globalDirOf(plan.prefix, plan.package);
      const declared = once(async () =>
        plan.upToDate
          ? installedSkills(runningDir(ctx.cli))
          : registrySkills(plannedNpm(plan, ctx), plan.package, plan.latest),
      );
      const judged = async (record: SkillsRecord | null): Promise<ProvenCopies> => {
        if (anyLeftovers(cleared)) {
          if (record !== null || (await sync.adopts(installedDir, await declared()))) {
            await sync.judge(installedDir, await declared());
          }
        }
        return sync.provenCopies(installedDir, declared);
      };
      const before = await sync.record();
      const willSync = before === null || !plan.upToDate || before.version !== plan.from;
      const proven = willSync ? await judged(before) : NOTHING_PROVEN;
      if (!plan.upToDate) await installPlanned(plan, ctx);
      const record = await sync.record();
      const { version, changelog } = readPackage(installedDir);
      const synced =
        record === null
          ? await sync.adopts(installedDir, installedSkills(installedDir))
          : record.version !== version;
      if (!synced)
        return { ...plan, skills: { ...NO_SKILL_CHANGES, leftovers: cleared }, changelog };
      const skills = await sync.installed(installedDir, cleared, proven, ctx.log);
      return { ...plan, skills, changelog };
    },
  });
}
