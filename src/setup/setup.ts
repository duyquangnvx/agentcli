import { z } from "zod";
import { configDirOf } from "../home.ts";
import { type Command, defineCommand } from "../index.ts";
import { SETUP_ERRORS } from "./errors.ts";
import type { Installer } from "./global.ts";
import { globalDirOf, packageNpm } from "./npm.ts";
import { readPackage } from "./package.ts";
import { recordOf, recordPath, writeRecord } from "./record.ts";
import {
  CLAUDE_CONFIG_DIR,
  linkFoldersOf,
  placeSkill,
  type SkillPlan,
  skillPlans,
} from "./skills.ts";

interface SetupPlan {
  package: string;
  from: string;
  latest: string;
  prefix: string;
  skills: SkillPlan[];
}

export function setupCommand({ npm, home, links, packageOf }: Installer): Command {
  return defineCommand({
    description:
      "Install the latest version of this CLI globally, with every Skill it declares, and record the Skills.",
    effect: "write",
    input: z.object({}),
    env: z.object({
      XDG_CONFIG_HOME: z
        .string()
        .optional()
        .describe(
          "Holds the CLI's config folder, where skills.json records the Skills. Default ~/.config.",
        ),
      CLAUDE_CONFIG_DIR,
    }),
    errors: SETUP_ERRORS,
    examples: [{ input: {} }],
    plan: async (_, ctx): Promise<SetupPlan> => {
      const pkg = packageOf(ctx.cli);
      const pkgNpm = packageNpm(npm, pkg);
      const latest = await pkgNpm.latestVersion();
      const prefix = await pkgNpm.globalPrefix();
      const globalDir = globalDirOf(prefix, pkg.name);
      return {
        package: pkg.name,
        from: pkg.version,
        latest,
        prefix,
        skills: skillPlans(pkg.skills, globalDir, home, linkFoldersOf(links, ctx.env)),
      };
    },
    apply: async (plan, ctx) => {
      const pkg = packageOf(ctx.cli);
      ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
      await packageNpm(npm, pkg).install(plan.latest);
      const installed = readPackage(globalDirOf(plan.prefix, pkg.name));
      const skills = skillPlans(
        installed.skills,
        installed.dir,
        home,
        linkFoldersOf(links, ctx.env),
      );
      for (const skill of skills) await placeSkill(skill);
      await writeRecord(
        recordPath(configDirOf(ctx.cli.name, ctx.env, home)),
        recordOf(installed.version, skills),
      );
      return { ...plan, skills };
    },
  });
}
