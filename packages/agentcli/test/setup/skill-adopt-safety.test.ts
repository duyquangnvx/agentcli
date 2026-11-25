import { readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import {
  backupRootOf,
  earlierInstall,
  type Machine,
  machine,
  OLD,
  readJson,
  runOn,
  skillFile,
  skillText,
  theirFolder,
} from "./machine.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

afterEach(() => {
  vi.mocked(rename).mockRestore();
});

const fsActual = (): Promise<typeof import("node:fs/promises")> =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const denied = (syscall: string): Error =>
  Object.assign(new Error(`EACCES: permission denied, ${syscall}`), { code: "EACCES" });

const stopAt = async (m: Machine, stops: (from: string, to: string) => boolean): Promise<void> => {
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (stops(String(from), String(to))) throw denied("rename");
    return actual.rename(from, to);
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);
};

const BACKUP_PATH: unknown = expect.stringContaining("skills-backup");

const isMoveToBackup = (to: string, m: Machine): boolean => to.startsWith(backupRootOf(m));

const isPlacing = (from: string, to: string, path: string): boolean =>
  to === path && basename(from).startsWith(".tool-new-");

test("setup stopped before moving the old copy aside finishes the adoption on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  await stopAt(m, (_, to) => isMoveToBackup(to, m));
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { adopt: [{ name: "tool" }] } });
  const { backup } = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0];
  expect(await skillText(backup)).toBe(OLD);
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  expect(await readJson(m.recordPath)).not.toHaveProperty(["skills", "tool", "backup"]);
});

test("setup stopped before moving the old copy aside refuses another Skill placed there meanwhile, and leaves it", async () => {
  const m = await machine();
  await earlierInstall(m);
  await stopAt(m, (_, to) => isMoveToBackup(to, m));
  const theirs = skillFile("other", "another CLI's Skill");
  await writeFile(join(m.copyOf("tool"), "SKILL.md"), theirs);

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
  expect(await skillText(m.copyOf("tool"))).toBe(theirs);
});

test.each([
  ["a relative link", "../../.agents/skills/tool"],
  ["an absolute link", null],
])(
  "setup stopped after moving the old copy aside, with %s to it, finishes on a re-run",
  async (_, target) => {
    const m = await machine();
    await earlierInstall(m);
    await rm(m.linkOf("tool"));
    await symlink(target ?? m.copyOf("tool"), m.linkOf("tool"), "dir");
    await stopAt(m, (from, to) => isPlacing(from, to, m.copyOf("tool")));
    expect(await readJson(m.recordPath)).toMatchObject({
      skills: { tool: { backup: BACKUP_PATH } },
    });

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  },
);

test.each([
  ["a link to the copy", null],
  ["a copy of the Skill", OLD],
])(
  "setup stopped before placing the link, the link path holding %s, finishes on a re-run",
  async (_, linkFolder) => {
    const m = await machine();
    await earlierInstall(m);
    if (linkFolder !== null) {
      await rm(m.linkOf("tool"));
      await theirFolder(m.linkOf("tool"), linkFolder);
    }
    await stopAt(m, (from, to) => isPlacing(from, to, m.linkOf("tool")));
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  },
);

test("setup stopped after a link folder became a link, before the record said so, finishes on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(m.linkOf("tool"), OLD);
  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  const record = JSON.parse(await readFile(m.recordPath, "utf8")) as {
    skills: { tool: { links: { hash: string | null }[] } };
  };
  const [link] = record.skills.tool.links;
  if (link === undefined) throw new Error("The record holds no link.");
  link.hash = "0".repeat(64);
  await writeFile(m.recordPath, JSON.stringify(record));

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
});
