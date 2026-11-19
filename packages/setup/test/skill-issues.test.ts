import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { skillIssues } from "../src/index.ts";
import { scratch } from "./machine.ts";

interface Layout {
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly files?: readonly string[];
}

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

  const issues = skillIssues(dir);

  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatch(/agentcli\.skills/);
});

test.each([
  ["without SKILL.md", ["skills/acme/README.md"]],
  ["whose SKILL.md is a folder", ["skills/acme/SKILL.md/README.md"]],
])("skillIssues reports a declared Skill folder %s", async (_, files) => {
  const dir = await packageWith({ manifest: { agentcli: { skills: ["skills/acme"] } }, files });

  expect(skillIssues(dir)).toEqual([`Skill "skills/acme" has no SKILL.md.`]);
});

test("skillIssues reports two Skills with one base name", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme", "extra/acme"] } },
    files: ["skills/acme/SKILL.md", "extra/acme/SKILL.md"],
  });

  expect(skillIssues(dir)).toEqual([
    `Skills "skills/acme" and "extra/acme" share the name "acme".`,
  ]);
});

test("skillIssues reports a Skill holding its own docs folder", async () => {
  const dir = await packageWith({
    manifest: { agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/SKILL.md", "skills/acme/docs/guide.md"],
  });

  expect(skillIssues(dir)).toEqual([
    `Skill "skills/acme" holds a docs folder; put docs in the folder agentcli.docs declares.`,
  ]);
});

test("skillIssues reports a Skill path that files does not ship", async () => {
  const dir = await packageWith({
    manifest: { files: ["dist", "skills/acme-admin"], agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/SKILL.md"],
  });

  expect(skillIssues(dir)).toEqual([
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

  expect(skillIssues(dir)).toEqual([]);
});

test("skillIssues of the example CLI is empty", () => {
  expect(skillIssues(join(import.meta.dirname, "../../../examples/todo"))).toEqual([]);
});
