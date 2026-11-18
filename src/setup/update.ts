import { lstat, realpath } from "node:fs/promises";
import { z } from "zod";
import { configDirOf } from "../home.ts";
import { type Command, defineCommand } from "../index.ts";
import { deniedAsWriteDenied, notGlobalInstall, SETUP_ERRORS } from "./errors.ts";
import type { Installer } from "./global.ts";
import { globalDirOf, packageNpm } from "./npm.ts";
import { setupLineFor } from "./package.ts";
import { assertNoConflict, readRecord, recordEnv, recordPath } from "./record.ts";
import {
  CLAUDE_CONFIG_DIR,
  exists,
  linkFoldersOf,
  placeSkill,
  type SkillPlan,
  skillPlans,
} from "./skills.ts";
import { compareVersions } from "./version.ts";

interface UpdatePlan {
  package: string;
  from: string;
  latest: string;
  prefix: string;
  upToDate: boolean;
  skills: SkillPlan[];
}

const isGlobalInstall = async (packageDir: string, globalDir: string): Promise<boolean> => {
  if (!(await exists(globalDir))) return false;
  const stats = await lstat(globalDir);
  return stats.isDirectory() && (await realpath(globalDir)) === (await realpath(packageDir));
};

const installedSkills = async (skills: readonly SkillPlan[]): Promise<SkillPlan[]> => {
  const installed: SkillPlan[] = [];
  for (const skill of skills) {
    if (!(await exists(skill.copy))) continue;
    const links: string[] = [];
    for (const link of skill.links) if (await exists(link)) links.push(link);
    installed.push({ ...skill, links });
  }
  return installed;
};

export function updateCommand({ npm, home, links, packageOf }: Installer): Command {
  return defineCommand({
    description: "Upgrade this global install to its latest version, and its Skills with it.",
    effect: "write",
    input: z.object({}),
    env: recordEnv.extend({ CLAUDE_CONFIG_DIR }),
    errors: SETUP_ERRORS,
    examples: [{ input: {} }],
    plan: async (_, ctx): Promise<UpdatePlan> => {
      const pkg = packageOf(ctx.cli);
      const pkgNpm = packageNpm(npm, pkg);
      const prefix = await pkgNpm.globalPrefix();
      const globalDir = globalDirOf(prefix, pkg.name);
      if (!(await deniedAsWriteDenied(() => isGlobalInstall(pkg.dir, globalDir)))) {
        throw notGlobalInstall(pkg.name, pkg.dir, setupLineFor(pkg));
      }
      const latest = await pkgNpm.latestVersion();
      const upToDate = compareVersions(pkg.version, latest) >= 0;
      const declared = skillPlans(pkg.skills, globalDir, home, linkFoldersOf(links, ctx.env));
      const skills = upToDate ? [] : await deniedAsWriteDenied(() => installedSkills(declared));
      const record = await readRecord(recordPath(configDirOf(ctx.cli.name, ctx.env, home)));
      await assertNoConflict(skills, record, ctx.cli.name);
      return { package: pkg.name, from: pkg.version, latest, prefix, upToDate, skills };
    },
    apply: async (plan, ctx) => {
      if (plan.upToDate) return plan;
      ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
      await packageNpm(npm, packageOf(ctx.cli)).install(plan.latest);
      for (const skill of plan.skills) await placeSkill(skill);
      return plan;
    },
  });
}
