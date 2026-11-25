import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { testWithFileModes } from "../platform.ts";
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
  expect(await skillText(join(backup, "copy"))).toBe(OLD);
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
  ["a quoted name with a comment", `---\nname: "tool" # the CLI\n---\nold`],
  [
    "a description block holding a name line",
    `---\nname: tool\ndescription: |\n  name: other\n---\nold`,
  ],
  [
    "a multi-line quoted description holding a name line",
    `---\ndescription: "first\n  name: other"\nname: tool\n---\nold`,
  ],
  ["an anchor", `---\nname: &a tool\n---\nold`],
  ["a tag", `---\nname: !!str tool\n---\nold`],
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
  ["a literal block scalar", "---\nname: |\n  tool\n---\nold"],
  ["a flow sequence", "---\nname: [tool]\n---\nold"],
  ["a boolean name", "---\nname: true\n---\nold"],
  ["a number name", "---\nname: 123\n---\nold"],
  ["a duplicate name", "---\nname: tool\nname: tool\n---\nold"],
  ["a quoted name key beside it", '---\nname: tool\n"name": other\n---\nold'],
  [
    "a binary key that reads as name",
    "---\nname: another-skill\n!!binary bmFtZQ==: tool\n---\nold",
  ],
  ["a quoted key", '---\nname: tool\n"description": x\n---\nold'],
  ["a binary name", "---\nname: !!binary dG9vbA==\n---\nold"],
  ["an alias name", "---\nother: &a tool\nname: *a\n---\nold"],
  [
    "a description block holding the name, and another name",
    "---\nname: other\ndescription: |\n  name: tool\n---\nold",
  ],
  ["YAML that does not parse", "---\nname: tool\nbad: [\n---\nold"],
  ["a list, not a mapping", "---\n- name: tool\n---\nold"],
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
  await earlierInstall(m, Buffer.concat([head, Buffer.from("\uFFFD")]));
  await rm(m.linkOf("tool"));
  await mkdir(m.linkOf("tool"));
  const theirs = Buffer.concat([head, Buffer.from([0x80])]);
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

test.each([
  ["something else", "something else"],
  ["the same copy", OLD],
])("setup refuses a backup path already holding %s, and leaves it", async (_, text) => {
  const m = await machine();
  await earlierInstall(m);
  const backup = await plannedBackup(m);
  await theirFolder(backup, text);

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: backup });
  expect(await skillText(backup)).toBe(text);
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
});

testWithFileModes(
  "setup moves the old copy into the backup, keeping its files' modes",
  async () => {
    const m = await machine();
    await earlierInstall(m);
    await writeFile(join(m.copyOf("tool"), "run.sh"), "#!/bin/sh\n", { mode: 0o755 });

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    const backup = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0].backup;
    expect((await stat(join(backup, "copy", "run.sh"))).mode & 0o777).toBe(0o755);
  },
);

test("setup refuses a copy whose SKILL.md is not UTF-8, and leaves it", async () => {
  const m = await machine();
  const text = Buffer.concat([
    Buffer.from("---\nname: tool\ndescription: "),
    Buffer.from([0xff]),
    Buffer.from("\n---\nold"),
  ]);
  await earlierInstall(m, text);

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
});

test("setup moves a link folder it replaces into the backup, keeping files only it held", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(m.linkOf("tool"), OLD);
  await writeFile(join(m.linkOf("tool"), "local-only.txt"), "kept here only");

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  const backup = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0].backup;
  expect(await readFile(join(backup, "links/0/local-only.txt"), "utf8")).toBe("kept here only");
  expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
});

test("setup refuses a record whose backup lies outside the config folder's skills-backup", async () => {
  const m = await machine();
  await earlierInstall(m);
  await mkdir(join(m.home, ".config/tool"), { recursive: true });
  await writeFile(
    m.recordPath,
    JSON.stringify({
      version: null,
      skills: {
        tool: {
          copy: m.copyOf("tool"),
          hash: "0".repeat(64),
          links: [],
          backup: join(m.home, ".claude/skills/foreign-backup"),
        },
      },
    }),
  );

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("RECORD_INVALID");
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
});
