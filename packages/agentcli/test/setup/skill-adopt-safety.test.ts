import {
  cp,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { testWithFileModes } from "../platform.ts";
import {
  backupRootOf,
  earlierInstall,
  isGone,
  isInstall,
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
  return { ...fs, rename: vi.fn(fs.rename), cp: vi.fn(fs.cp) };
});

afterEach(() => {
  vi.mocked(rename).mockRestore();
  vi.mocked(cp).mockRestore();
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
  expect(await skillText(join(backup, "copy"))).toBe(OLD);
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

const ANOTHER = skillFile("another-skill", "a Skill placed meanwhile");

const placeAnother = async (m: Machine): Promise<void> => {
  await mkdir(m.copyOf("tool"), { recursive: true });
  await writeFile(join(m.copyOf("tool"), "SKILL.md"), ANOTHER);
};

test.each([
  [
    "placing the new copy",
    (m: Machine) => (from: string, to: string) => isPlacing(from, to, m.copyOf("tool")),
  ],
  [
    "placing the link",
    (m: Machine) => (from: string, to: string) => isPlacing(from, to, m.linkOf("tool")),
  ],
])(
  "setup stopped before %s refuses another Skill placed at the copy path meanwhile, and leaves it",
  async (_, stops) => {
    const m = await machine();
    await earlierInstall(m);
    await stopAt(m, stops(m));
    await rm(m.copyOf("tool"), { recursive: true, force: true });
    await placeAnother(m);

    const r = await runOn(m, ["setup"]);
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
    expect(await skillText(m.copyOf("tool"))).toBe(ANOTHER);
  },
);

test("setup stopped before placing the new copy accepts the copy path holding exactly the copy it places", async () => {
  const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
  await earlierInstall(m);
  await stopAt(m, (from, to) => isPlacing(from, to, m.copyOf("tool")));
  await cp(join(m.packageDir, "skills/tool"), m.copyOf("tool"), { recursive: true });

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("the record keeps the adoption under way until the last step", async () => {
  const m = await machine();
  await earlierInstall(m);
  await stopAt(m, (from, to) => isPlacing(from, to, m.linkOf("tool")));
  expect(await readJson(m.recordPath)).toMatchObject({ skills: { tool: { backup: BACKUP_PATH } } });
});

test("setup stopped before moving the old copy aside refuses a skills-backup made a symlink meanwhile", async () => {
  const m = await machine();
  await earlierInstall(m);
  await stopAt(m, (_, to) => isMoveToBackup(to, m));
  const record = (await readJson(m.recordPath)) as { skills: { tool: { backup: string } } };
  const { backup } = record.skills.tool;
  const elsewhere = join(m.root, "elsewhere");
  await mkdir(join(elsewhere, basename(backup), "copy"), { recursive: true });
  await rm(backupRootOf(m), { recursive: true, force: true });
  await symlink(elsewhere, backupRootOf(m), "dir");

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: backupRootOf(m) });
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
});

const exdev = (): Error =>
  Object.assign(new Error("EXDEV: cross-device link not permitted, rename"), { code: "EXDEV" });

const acrossFileSystems = async (m: Machine): Promise<typeof import("node:fs/promises")> => {
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    const crosses =
      String(to).startsWith(backupRootOf(m)) !== String(from).startsWith(backupRootOf(m));
    if (crosses) throw exdev();
    return actual.rename(from, to);
  });
  return actual;
};

testWithFileModes(
  "setup moves the old copy across file systems by copying it, keeping modes",
  async () => {
    const m = await machine();
    await earlierInstall(m);
    await writeFile(join(m.copyOf("tool"), "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
    await acrossFileSystems(m);

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    const backup = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0].backup;
    expect(await skillText(join(backup, "copy"))).toBe(OLD);
    expect((await stat(join(backup, "copy/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
  },
);

test("setup stopped while copying the old copy across file systems finishes on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  const actual = await acrossFileSystems(m);
  vi.mocked(cp).mockImplementation(async (from, to, options) => {
    await actual.cp(from, to, options);
    if (String(to).startsWith(backupRootOf(m))) throw denied("copyfile");
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  vi.mocked(cp).mockImplementation(actual.cp);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  const backup = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0].backup;
  expect(await skillText(join(backup, "copy"))).toBe(OLD);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("setup stopped after copying the old copy across file systems, before removing it, finishes on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  const actual = await acrossFileSystems(m);
  let stopped = false;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (
      !stopped &&
      String(from) === m.copyOf("tool") &&
      basename(String(to)).startsWith(".tool-old-")
    ) {
      stopped = true;
      throw denied("rename");
    }
    const crosses =
      String(to).startsWith(backupRootOf(m)) !== String(from).startsWith(backupRootOf(m));
    if (crosses) throw exdev();
    return actual.rename(from, to);
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  expect(stopped).toBe(true);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  const backup = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0].backup;
  expect(await skillText(join(backup, "copy"))).toBe(OLD);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("setup stopped after copying a link folder across file systems, before removing it, finishes on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  await rm(m.linkOf("tool"));
  await theirFolder(m.linkOf("tool"), OLD);
  const actual = await fsActual();
  let stopped = false;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (
      !stopped &&
      String(from) === m.linkOf("tool") &&
      basename(String(to)).startsWith(".tool-old-")
    ) {
      stopped = true;
      throw denied("rename");
    }
    const crosses =
      String(to).startsWith(backupRootOf(m)) !== String(from).startsWith(backupRootOf(m));
    if (crosses) throw exdev();
    return actual.rename(from, to);
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  expect(stopped).toBe(true);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  const backup = (r.data as { skills: { adopt: [{ backup: string }] } }).skills.adopt[0].backup;
  expect(await skillText(join(backup, "links/0"))).toBe(OLD);
  expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
});

test("setup --dry-run after a stop with the new copy placed but not recorded plans what the run does", async () => {
  const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
  await earlierInstall(m);
  await stopAt(m, (from, to) => isPlacing(from, to, m.copyOf("tool")));
  await cp(join(m.packageDir, "skills/tool"), m.copyOf("tool"), { recursive: true });

  const planned = await runOn(m, ["setup", "--dry-run"]);
  expect(planned.error).toBeUndefined();
  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(planned.data).toMatchObject({ skills: { overwritten: [] } });
  expect(r.data).toMatchObject({ skills: { overwritten: [] } });
});

test("setup puts back an adoption's copy that a second stopped run left moved aside and someone changed, then refuses to resume before installing", async () => {
  const m = await machine();
  await earlierInstall(m);
  await stopAt(m, (_, to) => isMoveToBackup(to, m));
  const aside = join(m.home, ".agents/skills/.tool-old-0b9f3c2e-1d4a-4c8e-9f7a-2b6d8e1c5a3f");
  await rename(m.copyOf("tool"), aside);
  await writeFile(join(aside, "notes.md"), "my own notes");
  const installs = m.calls.filter(isInstall).length;

  const planned = await runOn(m, ["setup", "--dry-run"]);
  expect(planned.error).toBeUndefined();
  expect(planned.data).toMatchObject({
    skills: {
      deferred: true,
      adopt: [],
      leftovers: { restore: [{ aside, path: m.copyOf("tool") }] },
    },
  });

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
  expect(m.calls.filter(isInstall).length).toBe(installs);
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
  expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
});

const ASIDE = ".tool-old-0b9f3c2e-1d4a-4c8e-9f7a-2b6d8e1c5a3f";

const placedNotRecorded = async (m: Machine): Promise<void> => {
  await earlierInstall(m);
  await stopAt(m, (source, to) => isPlacing(source, to, m.copyOf("tool")));
  await cp(join(m.packageDir, "skills/tool"), m.copyOf("tool"), { recursive: true });
};

const leaveAside = (m: Machine): Promise<void> =>
  rename(m.copyOf("tool"), join(m.home, ".agents/skills", ASIDE));

const STATES = [
  ["at its path", async () => {}],
  ["moved aside", leaveAside],
] as const;

const RUNS = STATES.flatMap(([state, leave]) =>
  (["setup", "update"] as const).map((command) => [command, state, leave] as const),
);

test.each(RUNS)(
  "%s resumes an adoption whose placed copy's hash was not recorded, left %s, judges it against the version that placed it, then replaces it with the new version",
  async (command, _, leave) => {
    const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
    await placedNotRecorded(m);
    await leave(m);
    m.release("1.2.0", ["skills/tool"]);

    const r = await runOn(m, [command]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { overwritten: [] } });
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.2.0");
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.2.0");
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
    expect(await readJson(m.recordPath)).not.toHaveProperty(["skills", "tool", "backup"]);
  },
);

test.each(RUNS)(
  "%s resuming an adoption, its placed copy left %s, lists the copy as overwritten when someone changes it while npm installs",
  async (command, _, leave) => {
    const m = await machine({
      installed: "1.1.0",
      latest: "1.1.0",
      afterInstall: async (_dir, version) => {
        if (version !== "1.2.0") return;
        await writeFile(join(m.copyOf("tool"), "SKILL.md"), "changed while installing");
      },
    });
    await placedNotRecorded(m);
    await leave(m);
    m.release("1.2.0", ["skills/tool"]);

    const r = await runOn(m, [command]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { overwritten: [m.copyOf("tool")] } });
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.2.0");
  },
);

test.each(RUNS)(
  "%s resuming an adoption, its placed copy left %s, judges it by the Skill's name as the installed version declares it when the new version moves the folder",
  async (command, _, leave) => {
    const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
    await placedNotRecorded(m);
    await leave(m);
    m.release("1.2.0", ["renamed/tool"]);

    const r = await runOn(m, [command]);
    expect(r.error).toBeUndefined();
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.2.0");
  },
);

test.each(RUNS)(
  "%s refuses to resume an adoption, its copy left %s, that matches only a folder the installed version does not declare, before installing",
  async (command, _, leave) => {
    const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
    await earlierInstall(m);
    await stopAt(m, (source, to) => isPlacing(source, to, m.copyOf("tool")));
    await theirFolder(join(m.packageDir, "renamed/tool"), "not declared by 1.1.0");
    await cp(join(m.packageDir, "renamed/tool"), m.copyOf("tool"), { recursive: true });
    await leave(m);
    m.release("1.2.0", ["renamed/tool"]);
    const installs = m.calls.filter(isInstall).length;

    const r = await runOn(m, [command]);
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
    expect(m.calls.filter(isInstall).length).toBe(installs);
  },
);

test.each(RUNS)(
  "%s keeps an adoption's copy, left %s and changed since, when the new version drops the Skill, as --dry-run says",
  async (command, state, leave) => {
    const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
    await earlierInstall(m);
    await stopAt(m, (_, to) => isMoveToBackup(to, m));
    await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
    await leave(m);
    m.release("1.2.0", []);

    const synced = {
      kept: [m.copyOf("tool")],
      remove: [{ name: "tool", paths: [m.linkOf("tool")] }],
    };

    const planned = await runOn(m, [command, "--dry-run"]);
    expect(planned.error).toBeUndefined();
    expect(planned.data).toMatchObject({
      skills:
        state === "at its path"
          ? { ...synced, deferred: false }
          : {
              deferred: true,
              kept: [],
              remove: [],
              leftovers: { restore: [{ path: m.copyOf("tool") }] },
            },
    });

    const r = await runOn(m, [command]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { ...synced, deferred: false } });
    expect(await isGone(m.linkOf("tool"))).toBe(true);
    expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
    expect(await readJson(m.recordPath)).toEqual(expect.objectContaining({ skills: {} }));
  },
);
