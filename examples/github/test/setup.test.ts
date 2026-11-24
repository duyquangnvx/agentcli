import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { replace } from "@duyquangnvx/agentcli";
import {
  type NpmRun,
  npm,
  setupLineOf,
  skillHeaderOf,
  skillIssues,
} from "@duyquangnvx/agentcli/setup";
import { expect, test } from "vitest";

import { cli } from "../cli.ts";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const LATEST = "0.2.0";

const fakeNpm = (prefix: string): NpmRun => {
  return async (args) => {
    if (args[0] === "exec") return { code: 0, stdout: `${prefix}\n`, stderr: "" };
    if (args[0] === "view" && args.includes("agentcli")) {
      const declared = { skills: ["skills/gh-agent"] };
      return { code: 0, stdout: JSON.stringify(declared), stderr: "" };
    }
    if (args[0] === "view") return { code: 0, stdout: `${LATEST}\n`, stderr: "" };
    return { code: 1, stdout: "", stderr: `unexpected npm ${args.join(" ")}` };
  };
};

test("setup --dry-run plans the global install of gh-agent and its Skill, beside the auth commands", async () => {
  const home = await mkdtemp(join(tmpdir(), "gh-agent-home-"));
  const prefix = join(home, "prefix");
  const r = await cli.run(["setup", "--dry-run"], {
    env: { HOME: home },
    resources: [replace(npm, fakeNpm(prefix))],
  });
  expect(r.exitCode).toBe(0);
  expect(r.dryRun?.command).toBe("gh-agent setup");
  expect(r.data).toMatchObject({
    package: "gh-agent",
    from: "0.1.0",
    latest: LATEST,
    prefix,
    skills: {
      add: [
        {
          name: "gh-agent",
          copy: join(home, ".agents", "skills", "gh-agent"),
          links: [join(home, ".claude", "skills", "gh-agent")],
        },
      ],
      replace: [],
      remove: [],
    },
  });
});

test("one env declaration serves setup and the auth commands: HOME and XDG_CONFIG_HOME have one schema", async () => {
  const r = await cli.run(["--schema"]);
  expect(r.exitCode).toBe(0);
  const { commands } = r.data as {
    commands: { command: string; env?: { properties: Record<string, unknown> } }[];
  };
  const schemasOf = (name: string) =>
    commands.flatMap((c) => (c.env?.properties[name] ? [c.env.properties[name]] : []));
  for (const name of ["HOME", "XDG_CONFIG_HOME"]) {
    const schemas = schemasOf(name);
    expect(schemas.length).toBeGreaterThan(1);
    for (const schema of schemas) expect(schema).toEqual(schemas[0]);
  }
});

test("the declared Skills have no issues", () => {
  expect(skillIssues(packageDir)).toEqual([]);
});

test("the README holds the Setup Line", async () => {
  const line = setupLineOf(packageDir);
  expect(line).toBe("npx -y gh-agent@latest setup");
  expect(await readFile(join(packageDir, "README.md"), "utf8")).toContain(line);
});

test("the Skill holds the Skill Header", async () => {
  const { frontmatter, body } = skillHeaderOf(packageDir);
  const skill = await readFile(join(packageDir, "skills/gh-agent/SKILL.md"), "utf8");
  expect(skill).toContain(`\n${frontmatter}\n---\n`);
  expect(skill).toContain(body);
  expect(frontmatter).not.toContain("CHANGELOG");
  expect(body).not.toContain("changelog");
});
