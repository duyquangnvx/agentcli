import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { replace } from "@duyquangnvx/agentcli";
import {
  type NpmRun,
  npm,
  setupLineOf,
  skillHeaderOf,
  skillIssues,
} from "@duyquangnvx/agentcli/setup";
import { expect, test } from "vitest";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { cli } from "../src/cli.ts";

const { packageDir } = cli.info;
if (packageDir === null) throw new Error("The example CLI must be created with packageFrom.");
const LATEST = "0.2.0";

const fakeNpm = (prefix: string): NpmRun => {
  return async (args) => {
    if (args[0] === "exec") return { code: 0, stdout: `${prefix}\n`, stderr: "" };
    if (args[0] === "view" && args.includes("agentcli")) {
      const declared = { skills: ["skills/todo"], docs: "docs" };
      return { code: 0, stdout: JSON.stringify(declared), stderr: "" };
    }
    if (args[0] === "view") return { code: 0, stdout: `${LATEST}\n`, stderr: "" };
    return { code: 1, stdout: "", stderr: `unexpected npm ${args.join(" ")}` };
  };
};

test("setup --dry-run plans the global install of todo and its Skill, changing nothing", async () => {
  const home = await tempDir("todo-home-");
  const prefix = join(home, "prefix");
  const r = await cli.run(["setup", "--dry-run"], {
    env: { HOME: home },
    resources: [replace(npm, fakeNpm(prefix))],
  });
  expect(r.exitCode).toBe(0);
  expect(r.dryRun?.command).toBe("todo setup");
  expect(r.data).toMatchObject({
    package: "todo",
    from: "0.1.0",
    latest: LATEST,
    prefix,
    registry: null,
    skills: {
      add: [
        {
          name: "todo",
          copy: join(home, ".agents", "skills", "todo"),
          links: [join(home, ".claude", "skills", "todo")],
        },
      ],
      replace: [],
      remove: [],
    },
  });
});

test("the declared Skills have no issues", () => {
  expect(skillIssues(cli)).toEqual([]);
});

test("the README holds the Setup Line", async () => {
  const line = setupLineOf(cli);
  expect(line).toBe("npx -y todo@latest setup");
  expect(await readFile(join(packageDir, "README.md"), "utf8")).toContain(line);
});

test("the Skill holds the Skill Header", async () => {
  const { frontmatter, body } = skillHeaderOf(cli);
  const skill = await readFile(join(packageDir, "skills/todo/SKILL.md"), "utf8");
  expect(skill).toContain(`\n${frontmatter}\n---\n`);
  expect(skill).toContain(body);
  expect(frontmatter).toContain("Read(//**/node_modules/todo/CHANGELOG.md)");
  expect(body).toContain("the `changelog` field above");
});

test("update --help names the command and its Error Codes", async () => {
  const r = await cli.run(["update", "--help"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain("todo update");
  for (const code of ["NOT_GLOBAL_INSTALL", "SKILL_CONFLICT", "SKILL_INVALID"]) {
    expect(r.stdout).toContain(code);
  }
});
