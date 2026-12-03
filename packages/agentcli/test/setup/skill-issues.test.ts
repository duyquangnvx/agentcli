import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { type Cli, createCli } from "../../src/index.ts";
import { skillIssues } from "../../src/setup/index.ts";
import { testDenyingByMode } from "../platform.ts";
import { scratch } from "./machine.ts";

interface Layout {
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly files?: readonly string[];
}

const cliAt = (packageFrom: string): Cli => createCli({ name: "acme", packageFrom, commands: {} });

async function packageWith({ manifest, files = [] }: Layout): Promise<string> {
  const dir = await scratch();
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "acme", version: "1.0.0", ...manifest }),
  );
  for (const file of files) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), "");
  }
  return dir;
}

test("skillIssues reports an agentcli field of the wrong shape, naming the field", async () => {
  const dir = await packageWith({ manifest: { agentcli: { skills: "skills/acme" } } });

  const issues = skillIssues(cliAt(dir));

  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatch(/agentcli\.skills/);
});

test.each([
  ["without SKILL.md", ["skills/acme/README.md"], `Skill "skills/acme" has no SKILL.md.`],
  [
    "whose SKILL.md is a folder",
    ["skills/acme/SKILL.md/README.md"],
    `Skill "skills/acme" has a SKILL.md that is not a regular file.`,
  ],
])("skillIssues reports a declared Skill folder %s", async (_, files, issue) => {
  const dir = await packageWith({ manifest: { agentcli: { skills: ["skills/acme"] } }, files });

  expect(skillIssues(cliAt(dir))).toEqual([issue]);
});

test("skillIssues reports two Skills with one base name", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme", "extra/acme"] } },
    files: ["skills/acme/SKILL.md", "extra/acme/SKILL.md"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([
    `Skills "skills/acme" and "extra/acme" share the name "acme".`,
  ]);
});

test("skillIssues allows a Skill holding a docs folder of its own", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/SKILL.md", "skills/acme/docs/guide.md"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([]);
});

test("skillIssues reports a Skill path that files does not ship", async () => {
  const dir = await packageWith({
    manifest: { files: ["dist", "skills/acme-admin"], agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/SKILL.md"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([
    `"skills/acme" is not in "files", so the published package lacks it.`,
  ]);
});

test.each([
  ["a parent folder", ["./skills/"]],
  ["the path itself", ["skills/acme"]],
  ["a glob", ["skills/*"]],
  ["no files field", undefined],
])("skillIssues passes a Skill path shipped by %s", async (_, files) => {
  const dir = await packageWith({
    manifest: { ...(files && { files }), agentcli: { skills: ["./skills/acme/"] } },
    files: ["skills/acme/SKILL.md"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([]);
});

test("skillIssues of the example CLI is empty", () => {
  expect(skillIssues(cliAt(join(import.meta.dirname, "../../../../examples/todo")))).toEqual([]);
});

test.each([
  [".", `Skill "." has no folder name to install it under.`],
  ["skills/..", `Skill "skills/.." has no folder name to install it under.`],
  ["../outside", `Skill "../outside" is not a folder inside the package.`],
  ["/etc/acme", `Skill "/etc/acme" is not a folder inside the package.`],
  ["skills\\acme", `Skill "skills\\acme" holds a backslash; declare paths with /.`],
  ["skills/__proto__", `Skill "skills/__proto__" has no folder name to install it under.`],
  ["skills/constructor", `Skill "skills/constructor" has no folder name to install it under.`],
  ["skills/.hidden", `Skill "skills/.hidden" has no folder name to install it under.`],
  ["skills\0/acme", `Skill "skills\0/acme" holds a NUL character.`],
])("skillIssues reports a Skill declared at %s", async (path, issue) => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: [path] } },
    files: ["SKILL.md", "skills/SKILL.md"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([issue]);
});

test.each([
  ["out of the package", true],
  ["inside the package", false],
])("skillIssues reports a Skill folder that is a symlink %s", async (_, outside) => {
  const target = outside ? await scratch() : "";
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme"] } },
    files: ["real/acme/SKILL.md"],
  });
  if (outside) await writeFile(join(target, "SKILL.md"), "");
  await mkdir(join(dir, "skills"));
  await symlink(outside ? target : join(dir, "real/acme"), join(dir, "skills/acme"), "dir");

  expect(skillIssues(cliAt(dir))).toEqual([
    `Skill "skills/acme" is a symlink; declare the folder it points to, inside the package.`,
  ]);
});

test("skillIssues reports two Skills whose names differ only in case", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/Acme", "extra/acme"] } },
    files: ["skills/Acme/SKILL.md", "extra/acme/SKILL.md"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([
    `Skills "skills/Acme" and "extra/acme" share the name "acme".`,
  ]);
});

testDenyingByMode(
  "skillIssues on a Skill folder it may not read fails as WRITE_DENIED naming it",
  async () => {
    const dir = await packageWith({
      manifest: { agentcli: { skills: ["skills/acme"] } },
      files: ["skills/acme/SKILL.md"],
    });
    const skill = join(dir, "skills/acme");
    await chmod(skill, 0);
    try {
      expect(() => skillIssues(cliAt(dir))).toThrow(
        expect.objectContaining({ code: "WRITE_DENIED", hint: expect.stringContaining(skill) }),
      );
    } finally {
      await chmod(skill, 0o755);
    }
  },
);

test("skillIssues reports a Skill under a path where a file stands, as a Skill without SKILL.md", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme"] } },
    files: ["skills"],
  });

  expect(skillIssues(cliAt(dir))).toEqual([`Skill "skills/acme" has no SKILL.md.`]);
});

test("skillIssues reports a SKILL.md that is a symlink, which npm does not pack", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/README.md", "real.md"],
  });
  await symlink(join(dir, "real.md"), join(dir, "skills/acme/SKILL.md"));

  expect(skillIssues(cliAt(dir))).toEqual([
    `Skill "skills/acme" has a SKILL.md that is a symlink, which npm does not pack.`,
  ]);
});

test("skillIssues reports a package.json that stopped being JSON after the CLI started, naming the file", async () => {
  const dir = await packageWith({ manifest: {} });
  const cli = cliAt(dir);
  await writeFile(join(dir, "package.json"), "{ not json");

  const issues = skillIssues(cli);

  expect(issues).toHaveLength(1);
  expect(issues[0]?.startsWith(`${join(dir, "package.json")} is not JSON: `)).toBe(true);
});

test("a CLI created with a version instead of a package has no Skills to check", () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: {} });

  expect(() => skillIssues(cli)).toThrow(/create "acme" with createCli's packageFrom option/);
});
