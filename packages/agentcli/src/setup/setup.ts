import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { z } from "zod";

import {
  type CliInfo,
  type Command,
  ConfigDirEnv,
  defineCommand,
  defineResource,
} from "../index.ts";
import { messageOf } from "../internal/message.ts";
import { SURROUNDINGS } from "../internal/surroundings.ts";
import {
  foundEntry,
  UPDATE_CHECK,
  UpdateCheckFound,
  type UpdateCheckMarked,
  updateCachePath,
  writeUpdateCache,
} from "../internal/update-check.ts";
import { compareVersions, parseVersion } from "../internal/version.ts";
import { declaredSkillIssues } from "./declared.ts";
import {
  deniedSync,
  notGlobalInstall,
  SETUP_ERRORS,
  skillInvalid,
  UPDATE_ONLY_ERRORS,
} from "./errors.ts";
import { globalDirOf, type NpmRun, npm, type PackageNpm, packageNpm } from "./npm.ts";
import { once } from "./once.ts";
import { packageOf, runningDir, runningPackage, setupLineFor } from "./package.ts";
import { installedSkills, skillIssuesAt } from "./skill-issues.ts";
import { isLinkFolder } from "./skill-places.ts";
import { type DeclaredSource, SkillChanges, skillSync, type SyncWhen } from "./sync.ts";
import { presentAt } from "./what-is-at.ts";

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

interface SetupOptions {
  readonly links?: readonly string[] | undefined;
}

const READER = "globalSetup";

interface InstallContext {
  readonly npm: NpmRun;
  readonly signal: AbortSignal;
  readonly cli: CliInfo;
  readonly log: (message: string) => void;
}

const registrySkills = async (calls: PackageNpm, name: string, version: string) => {
  const skills = await calls.skillsOf(version);
  const issues = declaredSkillIssues(skills);
  if (issues.length > 0) throw skillInvalid(issues, `${name}@${version} on the registry`);
  return skills;
};

const assertRunningSkills = (cli: CliInfo): void => {
  const packageDir = runningDir(cli, READER);
  const issues = skillIssuesAt(packageDir);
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

type Target = Pick<z.infer<typeof Installed>, "latest" | "prefix">;

const runningThenRegistrySkills =
  (cli: CliInfo, calls: PackageNpm, name: string, target: () => Promise<Target>): DeclaredSource =>
  async () => {
    assertRunningSkills(cli);
    const { latest, prefix } = await target();
    return {
      packageDir: globalDirOf(prefix, name),
      skills: await registrySkills(calls, name, latest),
    };
  };

const ALWAYS: SyncWhen = { kind: "always" };

const SetUp = Installed.extend({
  skills: SkillChanges.describe("The Skills setup adds, adopts, replaces, removes and keeps"),
});

function setupCommand({ links }: SetupOptions): Command {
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
      const pkg = runningPackage(ctx.cli, READER);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      const target = once(async () => ({
        latest: await calls.latestVersion(),
        prefix: await calls.globalPrefix(),
      }));
      const declared = runningThenRegistrySkills(ctx.cli, calls, pkg.name, target);
      const { skills } = await skillSync(ctx.cli, ctx.env, links, ALWAYS).preview(declared);
      const { latest, prefix } = await target();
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
      const installedDir = globalDirOf(plan.prefix, plan.package);
      const calls = plannedNpm(plan, ctx);
      const { skills } = await skillSync(ctx.cli, ctx.env, links, ALWAYS).run({
        declared: runningThenRegistrySkills(ctx.cli, calls, plan.package, async () => plan),
        install: async () => {
          await installPlanned(plan, ctx);
          return installedDir;
        },
        log: ctx.log,
      });
      return { ...plan, skills };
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

const isRealDirectory = (path: string): boolean =>
  deniedSync(path, () => presentAt(path)?.kind === "folder");

const isSameDirectory = async (a: string, b: string): Promise<boolean> => {
  const [left, right] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
  return left.dev === right.dev && left.ino === right.ino;
};

const isGlobalInstall = async (packageDir: string, globalDir: string): Promise<boolean> =>
  isRealDirectory(globalDir) && (await isSameDirectory(globalDir, packageDir));

type UpdateTarget = Pick<
  z.infer<typeof Updated>,
  "package" | "from" | "latest" | "prefix" | "upToDate"
>;

const versionChanged = ({ upToDate, from, latest }: UpdateTarget): SyncWhen => ({
  kind: "versionChanged",
  version: upToDate ? from : latest,
});

const runningOrRegistrySkills =
  (target: UpdateTarget, running: string, calls: PackageNpm): DeclaredSource =>
  async () => ({
    packageDir: globalDirOf(target.prefix, target.package),
    skills: target.upToDate
      ? installedSkills(running)
      : await registrySkills(calls, target.package, target.latest),
  });

const updateCheckCommand = defineCommand({
  description: "Find the registry's latest version for --version, as an Update Check.",
  input: z.object({}),
  output: UpdateCheckFound,
  uses: { npm },
  run: async (_input, ctx) => {
    const pkg = runningPackage(ctx.cli, READER);
    const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
    const prefix = await calls.globalPrefix();
    if (!(await isGlobalInstall(pkg.packageDir, globalDirOf(prefix, pkg.name)))) {
      return { latest: null, global: false };
    }
    return { latest: await calls.latestVersion(), global: true };
  },
});

const updateCache = defineResource({
  create: (ctx) => ({
    recordLatest: async (latest: string): Promise<void> => {
      const { env, fallbackHome } = ctx[SURROUNDINGS];
      const path = updateCachePath(ctx.cli.name, env, fallbackHome);
      if (path === undefined) return;
      try {
        await writeUpdateCache(path, foundEntry(ctx.clock.now(), { latest, global: true }));
      } catch (error) {
        ctx.log(`Could not record the latest version in ${path}: ${messageOf(error)}`);
      }
    },
  }),
});

function updateCommand({ links }: SetupOptions): Command & UpdateCheckMarked<Command> {
  const update = defineCommand({
    description: "Upgrade this global install to its latest version.",
    effect: "write",
    input: z.object({}),
    output: Updated,
    env: SetupEnv,
    errors: { ...SETUP_ERRORS, ...UPDATE_ONLY_ERRORS },
    uses: { npm, updateCache },
    plan: async (_input, ctx) => {
      const pkg = runningPackage(ctx.cli, READER);
      const running = parseVersion(pkg.version);
      const calls = packageNpm({ run: ctx.npm, pkg, signal: ctx.signal, cliName: ctx.cli.name });
      const prefix = await calls.globalPrefix();
      const { packageDir } = pkg;
      if (!(await isGlobalInstall(packageDir, globalDirOf(prefix, pkg.name)))) {
        throw notGlobalInstall(pkg.name, packageDir, setupLineFor(pkg));
      }
      const latest = await calls.latestVersion();
      const upToDate = compareVersions(running, parseVersion(latest)) >= 0;
      const target = {
        package: pkg.name,
        from: pkg.version,
        latest,
        prefix,
        registry: pkg.registry,
        upToDate,
      };
      const { skills } = await skillSync(ctx.cli, ctx.env, links, versionChanged(target)).preview(
        runningOrRegistrySkills(target, packageDir, calls),
      );
      await ctx.updateCache.recordLatest(latest);
      return { ...target, skills, changelog: null };
    },
    apply: async (plan, ctx) => {
      const installedDir = globalDirOf(plan.prefix, plan.package);
      const { skills, installed } = await skillSync(
        ctx.cli,
        ctx.env,
        links,
        versionChanged(plan),
      ).run({
        declared: runningOrRegistrySkills(plan, runningDir(ctx.cli, READER), plannedNpm(plan, ctx)),
        install: async () => {
          if (!plan.upToDate) await installPlanned(plan, ctx);
          return installedDir;
        },
        log: ctx.log,
      });
      return { ...plan, skills, changelog: installed.changelog() };
    },
  });
  return { ...update, [UPDATE_CHECK]: updateCheckCommand };
}

export interface GlobalSetupOptions {
  /** The folders that get a link to each Skill's copy, each absolute or under `~/`. Default: `$CLAUDE_CONFIG_DIR/skills`, else `~/.claude/skills`. */
  readonly links?: readonly string[];
}

export interface GlobalSetup {
  readonly setup: Command;
  readonly update: Command;
}

/** The `setup` and `update` commands of a CLI that npm installs globally, read from the `package.json` in `createCli`'s `packageDir`. */
export function globalSetup({ links }: GlobalSetupOptions = {}): GlobalSetup {
  const relative = links?.filter((folder) => !isLinkFolder(folder)) ?? [];
  if (relative.length > 0) {
    throw new Error(
      `globalSetup's links must be absolute or start with ~/, not ${relative.map((folder) => `"${folder}"`).join(", ")}.`,
    );
  }
  return { setup: setupCommand({ links }), update: updateCommand({ links }) };
}
