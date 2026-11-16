import { join } from "node:path";
import { z } from "zod";
import { type Command, defineCommand } from "../index.ts";
import { SETUP_ERRORS } from "./errors.ts";
import { globalDirOf, npmCaller } from "./npm.ts";
import { placeSkill, type SkillPlan } from "./skill.ts";
import type { Installer } from "./update.ts";

interface SetupPlan {
  package: string;
  from: string;
  latest: string;
  prefix: string;
  skill: SkillPlan | null;
}

export function setupCommand({ pkg, setupLine, npm, skill }: Installer): Command {
  const runNpm = npmCaller(npm, pkg.registryFlags);

  return defineCommand({
    description: `Install the latest ${pkg.name} globally, with its skill. On a machine without it, run: ${setupLine}`,
    effect: "write",
    input: z.object({}),
    errors: SETUP_ERRORS,
    examples: [{ description: `On a machine without ${pkg.name}: ${setupLine}`, input: {} }],
    plan: async (): Promise<SetupPlan> => {
      const latest = await runNpm(["view", `${pkg.name}@latest`, "version"]);
      const prefix = await runNpm(["prefix", "-g"]);
      const globalDir = globalDirOf(prefix, pkg.name);
      return {
        package: pkg.name,
        from: pkg.version,
        latest,
        prefix,
        skill: skill && {
          from: join(globalDir, skill.path),
          copy: skill.copy,
          links: [...skill.links],
        },
      };
    },
    apply: async (plan, ctx) => {
      ctx.log(`Installing ${plan.package}@${plan.latest} into ${plan.prefix}`);
      await runNpm(["install", "-g", `${plan.package}@${plan.latest}`]);
      if (plan.skill) await placeSkill(plan.skill);
      return plan;
    },
  });
}
