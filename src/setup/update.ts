import { lstat, realpath } from "node:fs/promises";
import { z } from "zod";
import { type Command, defineCommand } from "../index.ts";
import { deniedAsWriteDenied, notGlobalInstall, SETUP_ERRORS } from "./errors.ts";
import type { Installer } from "./global.ts";
import { globalDirOf, packageNpm } from "./npm.ts";
import { readPackage, setupLineFor } from "./package.ts";
import { assertNoConflict, readRecord, recordEnv, recordPathOf, writeRecord } from "./record.ts";
import { CLAUDE_CONFIG_DIR, exists, linkFoldersOf, skillPlans } from "./skills.ts";
import { declaredIn, NO_SYNC, planSync, recordOf, runSync, type SkillSync } from "./sync.ts";
import { compareVersions } from "./version.ts";

interface UpdatePlan {
  package: string;
  from: string;
  latest: string;
  prefix: string;
  upToDate: boolean;
  skills: SkillSync;
}

const isGlobalInstall = async (packageDir: string, globalDir: string): Promise<boolean> => {
  if (!(await exists(globalDir))) return false;
  const stats = await lstat(globalDir);
  return stats.isDirectory() && (await realpath(globalDir)) === (await realpath(packageDir));
};

export function updateCommand({ npm, home, links, packageOf }: Installer): Command {
  return defineCommand({
    description:
      "Upgrade this global install to its latest version, and sync the Skills recorded by setup.",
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
      const plan = { package: pkg.name, from: pkg.version, latest, prefix, upToDate };
      const record = await readRecord(recordPathOf(ctx.cli.name, ctx.env, home), ctx.cli.name);
      if (record === null || (upToDate && record.version === pkg.version)) {
        return { ...plan, skills: NO_SYNC };
      }
      const declaredPaths = upToDate ? pkg.skills : await pkgNpm.skillsOf(latest);
      const declared = skillPlans(declaredPaths, globalDir, home, linkFoldersOf(links, ctx.env));
      const skills = planSync(declared, record);
      await assertNoConflict(declaredIn(skills), record, ctx.cli.name);
      return { ...plan, skills };
    },
    apply: async (plan, ctx) => {
      const pkg = packageOf(ctx.cli);
      if (!plan.upToDate) {
        ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
        await packageNpm(npm, pkg).install(plan.latest);
      }
      const recordPath = recordPathOf(ctx.cli.name, ctx.env, home);
      const record = await readRecord(recordPath, ctx.cli.name);
      const installed = readPackage(globalDirOf(plan.prefix, pkg.name));
      if (record === null || record.version === installed.version) {
        return { ...plan, skills: { ...NO_SYNC, kept: [] } };
      }
      const declared = skillPlans(
        installed.skills,
        installed.dir,
        home,
        linkFoldersOf(links, ctx.env),
      );
      const skills = await runSync(planSync(declared, record), record, installed.docs);
      await writeRecord(recordPath, await recordOf(installed.version, installed.dir, declared));
      return { ...plan, skills };
    },
  });
}
