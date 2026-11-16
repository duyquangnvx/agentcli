import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Command, defineCommand } from "../index.ts";
import { notGlobalInstall, SETUP_ERRORS } from "./errors.ts";
import { type NpmRunner, npmCaller } from "./npm.ts";
import type { Package } from "./package.ts";
import { exists, placeSkill, type SkillPlan, type SkillTargets } from "./skill.ts";
import { compareVersions } from "./version.ts";

export interface Installer {
  readonly pkg: Package;
  readonly setupLine: string;
  readonly npm: NpmRunner;
  readonly skill: SkillTargets | null;
}

interface UpdatePlan {
  package: string;
  from: string;
  latest: string;
  prefix: string;
  upToDate: boolean;
  skill: SkillPlan | null;
}

const globalDirOf = (prefix: string, name: string): string =>
  process.platform === "win32"
    ? join(prefix, "node_modules", name)
    : join(prefix, "lib", "node_modules", name);

const isGlobalInstall = async (packageDir: string, globalDir: string): Promise<boolean> => {
  if (!(await exists(globalDir))) return false;
  const stats = await lstat(globalDir);
  return stats.isDirectory() && (await realpath(globalDir)) === (await realpath(packageDir));
};

const installedSkill = async (
  skill: SkillTargets | null,
  globalDir: string,
): Promise<SkillPlan | null> => {
  if (!skill || !(await exists(skill.copy))) return null;
  const links: string[] = [];
  for (const link of skill.links) if (await exists(link)) links.push(link);
  return { from: join(globalDir, skill.path), copy: skill.copy, links };
};

export function updateCommand({ pkg, setupLine, npm, skill }: Installer): Command {
  const runNpm = npmCaller(npm, pkg.registryFlags);

  return defineCommand({
    description: `Upgrade this global install of ${pkg.name} to its latest version, and its skill with it.`,
    effect: "write",
    input: z.object({}),
    errors: SETUP_ERRORS,
    examples: [{ input: {} }],
    plan: async (): Promise<UpdatePlan> => {
      const prefix = await runNpm(["prefix", "-g"]);
      const globalDir = globalDirOf(prefix, pkg.name);
      if (!(await isGlobalInstall(pkg.dir, globalDir))) {
        throw notGlobalInstall(pkg.name, pkg.dir, setupLine);
      }
      const latest = await runNpm(["view", `${pkg.name}@latest`, "version"]);
      const upToDate = compareVersions(pkg.version, latest) >= 0;
      return {
        package: pkg.name,
        from: pkg.version,
        latest,
        prefix,
        upToDate,
        skill: upToDate ? null : await installedSkill(skill, globalDir),
      };
    },
    apply: async (plan, ctx) => {
      if (plan.upToDate) return plan;
      ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
      await runNpm(["install", "-g", `${plan.package}@${plan.latest}`]);
      if (plan.skill) await placeSkill(plan.skill);
      return plan;
    },
  });
}
