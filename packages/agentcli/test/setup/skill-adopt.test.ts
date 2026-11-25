import { existsSync } from "node:fs";
import { mkdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import {
  HASH,
  isInstall,
  type Machine,
  machine,
  readJson,
  runOn,
  skillText,
  theirFolder,
} from "./machine.ts";

const skillFile = (name: string, body: string): string =>
  `---\nname: ${name}\ndescription: Use the tool.\n---\n\n${body}\n`;

const OLD = skillFile("tool", "the earlier install's tool");

const earlierInstall = async (m: Machine, text = OLD): Promise<void> => {
  await mkdir(m.copyOf("tool"), { recursive: true });
  await writeFile(join(m.copyOf("tool"), "SKILL.md"), text);
  await mkdir(dirname(m.linkOf("tool")), { recursive: true });
  await symlink("../../.agents/skills/tool", m.linkOf("tool"), "dir");
};

const backupOf = (m: Machine): unknown =>
  expect.stringContaining(join(m.home, ".config/tool/skills-backup/tool-"));

test("setup adopts an unrecorded copy whose SKILL.md names the Skill, keeping the old copy in the config folder", async () => {
  const m = await machine();
  await earlierInstall(m);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: { add: [], adopt: [{ name: "tool", copy: m.copyOf("tool"), backup: backupOf(m) }] },
  });
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
  expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
  const { backup } = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0];
  expect(await skillText(backup)).toBe(OLD);
  expect(await readJson(m.recordPath)).toEqual({
    version: "1.1.0",
    skills: {
      tool: { copy: m.copyOf("tool"), hash: HASH, links: [{ path: m.linkOf("tool"), hash: null }] },
    },
  });
});

test.each([
  ["no SKILL.md", null],
  ["a SKILL.md naming another Skill", skillFile("other", "another Skill")],
  ["a SKILL.md without frontmatter", "skill of an earlier install"],
])(
  "setup over an unrecorded copy holding %s fails as SKILL_CONFLICT and leaves it",
  async (_, text) => {
    const m = await machine();
    await mkdir(m.copyOf("tool"), { recursive: true });
    if (text !== null) await writeFile(join(m.copyOf("tool"), "SKILL.md"), text);

    const r = await runOn(m, ["setup"]);
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
    expect(m.calls.some(isInstall)).toBe(false);
    if (text !== null) expect(await skillText(m.copyOf("tool"))).toBe(text);
    expect(existsSync(join(m.home, ".config/tool"))).toBe(false);
  },
);

test("setup over an adoptable copy whose link points elsewhere fails as SKILL_CONFLICT naming the link", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(join(m.root, "elsewhere"), OLD);
  await symlink(join(m.root, "elsewhere"), m.linkOf("tool"), "dir");

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.linkOf("tool") });
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
});

test("setup adopts a link folder holding a copy of the Skill, where a link could not be made", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(m.linkOf("tool"), OLD);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { adopt: [{ name: "tool" }] } });
  expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

test("setup over an adoptable copy whose link folder holds a different Skill fails as SKILL_CONFLICT", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(m.linkOf("tool"), skillFile("tool", "my own tool"));

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.linkOf("tool") });
  expect(await skillText(m.linkOf("tool"))).toBe(skillFile("tool", "my own tool"));
});

test("setup adopts a copy with no link yet, and links it", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

test.each([
  ["a quoted name", `---\nname: "tool"\n---\nold`],
  ["a name with a comment", `---\ndescription: x\nname: tool # the CLI\n---\nold`],
  ["CRLF line ends", `---\r\nname: tool\r\n---\r\nold`],
])("setup adopts a copy whose frontmatter gives %s", async (_, text) => {
  const m = await machine();
  await earlierInstall(m, text);
  expect((await runOn(m, ["setup"])).error).toBeUndefined();
});

test("setup --dry-run lists the adoption and its backup, and changes nothing", async () => {
  const m = await machine();
  await earlierInstall(m);

  const r = await runOn(m, ["setup", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { adopt: [{ name: "tool", backup: backupOf(m) }] } });
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
  expect(existsSync(join(m.home, ".config/tool"))).toBe(false);
});

test("update without skills.json adopts the Skill an earlier install left, and records it", async () => {
  const m = await machine();
  await earlierInstall(m);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { adopt: [{ name: "tool", backup: backupOf(m) }] } });
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
  expect(await readJson(m.recordPath)).toMatchObject({ version: "1.1.0" });

  const again = await runOn(m, ["update"]);
  expect(again.data).toMatchObject({ upToDate: true, skills: { adopt: [], replace: [] } });
});

test("update --dry-run without skills.json lists the adoption and changes nothing", async () => {
  const m = await machine();
  await earlierInstall(m);

  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { adopt: [{ name: "tool" }] } });
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
});

test("update at the latest version without skills.json adopts the Skill, from the running package", async () => {
  const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
  await earlierInstall(m);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ upToDate: true, skills: { adopt: [{ name: "tool" }] } });
  expect(m.calls.some(isInstall)).toBe(false);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("update without skills.json leaves a same-named copy whose link points elsewhere, since it is not adoptable", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(join(m.root, "elsewhere"), OLD);
  await symlink(join(m.root, "elsewhere"), m.linkOf("tool"), "dir");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { add: [], adopt: [], replace: [] } });
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
  expect(existsSync(m.recordPath)).toBe(false);
});
