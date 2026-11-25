import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  backupRootOf,
  earlierInstall,
  HASH,
  isInstall,
  type Machine,
  machine,
  OLD,
  readJson,
  runOn,
  skillText,
  skillFile,
  theirFolder,
} from "./machine.ts";

// oxlint-disable-next-line vitest/no-disabled-tests -- Windows has no mkfifo.
const testWithFifos = test.skipIf(process.platform === "win32");

const backupOf = (m: Machine): unknown => expect.stringContaining(join(backupRootOf(m), "tool-"));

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

test.each([
  ["a continuation line", "---\nname: tool\n  from another CLI\n---\nold"],
  ["a continuation after a blank line", "---\nname: tool\n\n  from another CLI\n---\nold"],
  ["a literal block scalar", "---\nname: |\n  tool\n---\nold"],
  ["a folded block scalar", "---\nname: >-\n  tool\n---\nold"],
  ["a flow sequence", "---\nname: [tool]\n---\nold"],
  ["a flow mapping", "---\nname: {tool: 1}\n---\nold"],
  ["an anchor", "---\nname: &a tool\n---\nold"],
  ["an alias", "---\nother: &a tool\nname: *a\n---\nold"],
  ["a tag", "---\nname: !!str tool\n---\nold"],
  ["a duplicate name", "---\nname: tool\nname: tool\n---\nold"],
  ["a quoted name key beside it", '---\nname: tool\n"name": other\n---\nold'],
  ["a complex key", "---\n? name\n: other\nname: tool\n---\nold"],
  ["a merge key", "---\n<<: {name: other}\nname: tool\n---\nold"],
  ["a tab-indented line", "---\nname: tool\n\tfrom another CLI\n---\nold"],
  ["a quoted name with a continuation", '---\nname: "tool\n  other"\n---\nold'],
  ["no closing fence", "---\nname: tool\nold"],
])("setup refuses a copy whose frontmatter has %s, and leaves it", async (_, text) => {
  const m = await machine();
  await earlierInstall(m, text);

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
  expect(await skillText(m.copyOf("tool"))).toBe(text);
});

test("setup refuses a link folder whose SKILL.md differs from the copy's only in bytes that decode alike", async () => {
  const m = await machine();
  const head = Buffer.from("---\nname: tool\n---\nold ");
  await earlierInstall(m, Buffer.concat([head, Buffer.from([0x80])]));
  await rm(m.linkOf("tool"));
  await mkdir(m.linkOf("tool"));
  const theirs = Buffer.concat([head, Buffer.from([0x81])]);
  await writeFile(join(m.linkOf("tool"), "SKILL.md"), theirs);

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.linkOf("tool") });
  expect(await readFile(join(m.linkOf("tool"), "SKILL.md"))).toEqual(theirs);
});

test.each(["setup", "setup --dry-run"])(
  "%s refuses a backup folder that is a symlink, and writes nothing through it",
  async (command) => {
    const m = await machine();
    await earlierInstall(m);
    await theirFolder(m.copyOf("tool-tool"), "someone else's Skill");
    await mkdir(join(m.home, ".config/tool"), { recursive: true });
    await symlink(join(m.home, ".agents/skills"), backupRootOf(m), "dir");

    const r = await runOn(m, command.split(" "));
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: backupRootOf(m) });
    expect((await readdir(join(m.home, ".agents/skills"))).toSorted()).toEqual([
      "tool",
      "tool-tool",
    ]);
    expect(await skillText(m.copyOf("tool"))).toBe(OLD);
  },
);

test("setup refuses a backup folder that is a file", async () => {
  const m = await machine();
  await earlierInstall(m);
  await mkdir(join(m.home, ".config/tool"), { recursive: true });
  await writeFile(backupRootOf(m), "a file");

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: backupRootOf(m) });
});

const plannedBackup = async (m: Machine): Promise<string> => {
  const r = await runOn(m, ["setup", "--dry-run"]);
  const backup = (r.data as { skills: { adopt: { backup: string }[] } }).skills.adopt[0]?.backup;
  if (backup === undefined) throw new Error("The dry run planned no adoption.");
  return backup;
};

test("setup refuses a backup path already holding something else, and leaves it", async () => {
  const m = await machine();
  await earlierInstall(m);
  const backup = await plannedBackup(m);
  await theirFolder(backup, "something else");

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: backup });
  expect(await skillText(backup)).toBe("something else");
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
});

test("setup keeps a backup an earlier run already made of the same copy", async () => {
  const m = await machine();
  await earlierInstall(m);
  const backup = await plannedBackup(m);
  await theirFolder(backup, OLD);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { adopt: [{ backup }] } });
  expect(await skillText(backup)).toBe(OLD);
});

testWithFifos.each(["setup", "setup --dry-run"])(
  "%s refuses a copy holding something other than files, folders and links",
  async (command) => {
    const m = await machine();
    await earlierInstall(m);
    execFileSync("mkfifo", [join(m.copyOf("tool"), "pipe")]);

    const r = await runOn(m, command.split(" "));
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
    expect(existsSync(backupRootOf(m))).toBe(false);
  },
);
