import { z } from "zod";
import { type Command, defineCommand } from "../index.ts";
import { SETUP_ERRORS } from "./errors.ts";
import type { Installer } from "./global.ts";
import { globalDirOf, packageNpm } from "./npm.ts";
import { readPackage } from "./package.ts";
import { assertNoConflict, readRecord, recordEnv, recordPathOf } from "./record.ts";
import { CLAUDE_CONFIG_DIR, linkFoldersOf, skillPlans } from "./skills.ts";
import { declaredIn, planSync, syncSkills, type SkillSync } from "./sync.ts";
import { compareVersions } from "./version.ts";

interface SetupPlan {
  package: string;
  from: string;
  latest: string;
  prefix: string;
  skills: SkillSync;
}

export function setupCommand({ npm, home, links, packageOf }: Installer): Command {
  return defineCommand({
    description:
      "Install the latest version of this CLI globally, sync the Skills it declares, and record them.",
    effect: "write",
    input: z.object({}),
    env: recordEnv.extend({ CLAUDE_CONFIG_DIR }),
    errors: SETUP_ERRORS,
    examples: [{ input: {} }],
    plan: async (_, ctx): Promise<SetupPlan> => {
      const pkg = packageOf(ctx.cli);
      const pkgNpm = packageNpm(npm, pkg);
      const latest = await pkgNpm.latestVersion();
      const prefix = await pkgNpm.globalPrefix();
      const globalDir = globalDirOf(prefix, pkg.name);
      const isLatest = compareVersions(pkg.version, latest) >= 0;
      const declaredPaths = isLatest ? pkg.skills : await pkgNpm.skillsOf(latest);
      const declared = skillPlans(declaredPaths, globalDir, home, linkFoldersOf(links, ctx.env));
      const record = await readRecord(recordPathOf(ctx.cli.name, ctx.env, home), ctx.cli.name);
      const skills = planSync(declared, record);
      await assertNoConflict(declaredIn(skills), record, ctx.cli.name);
      return { package: pkg.name, from: pkg.version, latest, prefix, skills };
    },
    apply: async (plan, ctx) => {
      const pkg = packageOf(ctx.cli);
      ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
      await packageNpm(npm, pkg).install(plan.latest);
      const installed = readPackage(globalDirOf(plan.prefix, pkg.name));
      const declared = skillPlans(
        installed.skills,
        installed.dir,
        home,
        linkFoldersOf(links, ctx.env),
      );
      const recordPath = recordPathOf(ctx.cli.name, ctx.env, home);
      const record = await readRecord(recordPath, ctx.cli.name);
      const sync = planSync(declared, record);
      await assertNoConflict(declaredIn(sync), record, ctx.cli.name);
      const skills = await syncSkills(sync, record, recordPath, installed);
      return { ...plan, skills };
    },
  });
}
