import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { replace } from "../../src/index.ts";
import { npm } from "../../src/setup/index.ts";
import { testDenyingByMode } from "../platform.ts";
import {
  cliOf,
  isGone,
  isInstall,
  type Machine,
  machine,
  npmFailure,
  readJson,
  runOn,
  SKILL,
  setUpAt,
  skillText,
  theirFolder,
  SETUP_FILE_WORK_TEST_MS,
} from "./machine.ts";

// oxlint-disable-next-line vitest/no-disabled-tests -- Windows resolves ".." in a symlink's target before following the links in it, so there this link points at the copy and update removes it.
const testWithPhysicalSymlinks = test.skipIf(process.platform === "win32");

vi.setConfig({ testTimeout: SETUP_FILE_WORK_TEST_MS });

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), readdir: vi.fn(fs.readdir), cp: vi.fn(fs.cp) };
});

afterEach(() => {
  vi.mocked(rename).mockRestore();
  vi.mocked(readdir).mockRestore();
  vi.mocked(cp).mockRestore();
});

const fsActual = (): Promise<typeof import("node:fs/promises")> =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const denied = (syscall: string): Error =>
  Object.assign(new Error(`EACCES: permission denied, ${syscall}`), { code: "EACCES" });

const V1 = ["skills/tracker", "skills/tracker-old"];
const V2 = ["skills/tracker", "skills/tracker-admin"];

testWithPhysicalSymlinks(
  "update keeps a dropped Skill's link whose target climbs out through a symlinked folder",
  async () => {
    const m = await setUpAt("1.0.0", V1);
    const links = join(m.home, ".claude/skills");
    const deep = join(m.root, "elsewhere/a/b");
    await mkdir(deep, { recursive: true });
    await symlink(deep, join(links, "alias"), "dir");
    const theirs = join(m.root, ".agents/skills/tracker-old");
    await theirFolder(theirs, "someone else's tracker-old");
    await rm(m.linkOf("tracker-old"));
    await symlink("alias/../../../.agents/skills/tracker-old", m.linkOf("tracker-old"), "dir");
    m.release("2.0.0", V2);

    const r = await runOn(m, ["update"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { kept: [m.linkOf("tracker-old")] } });
    expect(await skillText(m.linkOf("tracker-old"))).toBe("someone else's tracker-old");
  },
);

test("a sync that fails partway leaves no version in the record, so update syncs again", async () => {
  const m = await setUpAt("1.0.0", ["skills/tracker", "skills/tracker-admin"]);
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (String(to) === m.linkOf("tracker-admin")) throw denied("rename");
    return actual.rename(from, to);
  });
  const failed = await runOn(m, ["setup"]);
  expect(failed.error?.code).toBe("WRITE_DENIED");
  expect(await readJson(m.recordPath)).toMatchObject({ version: null });
  vi.mocked(rename).mockImplementation(actual.rename);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ upToDate: true, skills: { replace: [{}, {}] } });
  expect(await readJson(m.recordPath)).toMatchObject({ version: "1.0.0" });
});

test("the record holds the hash of what setup staged, so a change made as the copy lands is not taken as its own", async () => {
  const m = await machine();
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await actual.rename(from, to);
    if (String(to) === m.copyOf("tool") && basename(String(from)).startsWith(".tool-new-")) {
      await writeFile(join(m.copyOf("tool"), "notes.md"), "written meanwhile");
    }
  });
  expect((await runOn(m, ["setup"], {}, await m.npxCache())).error).toBeUndefined();
  vi.mocked(rename).mockImplementation(actual.rename);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [m.copyOf("tool")] } });
});

test("a copy that cannot be read once moved aside is put back before setup fails", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const actual = await fsActual();
  vi.mocked(readdir).mockImplementation(((path: string, options: never) => {
    if (basename(path).startsWith(".tool-old-")) return Promise.reject(denied("scandir"));
    return actual.readdir(path, options);
  }) as typeof readdir);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("WRITE_DENIED");
  vi.mocked(readdir).mockRestore();
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
});

const LEFT = "0b9f3c2e-1d4a-4c8e-9f7a-2b6d8e1c5a3f";
const MIDDLE = "6c1d2a4b-8e3f-4a7c-b5d9-0f2e4c6a8b1d";
const LAST = "e4a7c9b2-3f1d-4e8a-a6c5-9d2b0f7e1c3a";

test("setup deletes the staged copies an earlier run left behind", async () => {
  const m = await machine();
  const skills = join(m.home, ".agents/skills");
  await theirFolder(join(skills, `.tool-new-${LEFT}`), "staged earlier");
  await theirFolder(join(m.home, `.claude/skills/.tool-new-${LEFT}`), "staged earlier");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await readdir(skills)).toEqual(["tool"]);
  expect(await readdir(join(m.home, ".claude/skills"))).toEqual(["tool"]);
});

test("update deletes a moved-aside copy an earlier run left beside a recorded Skill", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const skills = join(m.home, ".agents/skills");
  await theirFolder(join(skills, `.tool-old-${LEFT}`), "moved aside earlier");
  await theirFolder(join(m.home, `.claude/skills/.tool-old-${LEFT}`), "moved aside earlier");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
  expect(await readdir(skills)).toEqual(["tool"]);
  expect(await readdir(join(m.home, ".claude/skills"))).toEqual(["tool"]);
});

test("update at the installed version still deletes a moved-aside copy beside a recorded Skill, and leaves a staged one", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  const skills = join(m.home, ".agents/skills");
  await theirFolder(join(skills, `.tool-old-${LEFT}`), "moved aside earlier");
  await theirFolder(join(skills, `.tool-new-${LEFT}`), "staged earlier");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    upToDate: true,
    skills: {
      deferred: false,
      leftovers: { restore: [], delete: [join(skills, `.tool-old-${LEFT}`)] },
    },
  });
  expect((await readdir(skills)).toSorted()).toEqual([`.tool-new-${LEFT}`, "tool"]);
});

test("update at the installed version deletes a moved-aside copy and does not read the declared Skills, which it does not sync", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  const skills = join(m.home, ".agents/skills");
  await theirFolder(join(skills, `.tool-old-${LEFT}`), "moved aside earlier");
  const outside = join(m.root, "outside-tool");
  await rename(join(m.packageDir, SKILL), outside);
  await symlink(outside, join(m.packageDir, SKILL), "dir");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ upToDate: true, skills: { overwritten: [] } });
  expect(await readdir(skills)).toEqual(["tool"]);
});

test("setup clears what an earlier run left beside a recorded Skill although npm install fails", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await rename(m.copyOf("tool"), join(m.home, `.agents/skills/.tool-old-${LEFT}`));
  const failing = {
    ...m,
    npm: async (args: readonly string[]) => (isInstall(args) ? npmFailure("boom\n") : m.npm(args)),
  };

  const r = await runOn(failing, ["setup"]);
  expect(r.error?.code).toBe("NPM_FAILED");
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
});

test("setup leaves a moved-aside-looking folder beside a Skill path this CLI has no record of", async () => {
  const m = await machine();
  const theirs = join(m.home, `.claude/skills/.tool-old-${LEFT}`);
  await theirFolder(theirs, "another CLI's tool");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await skillText(theirs)).toBe("another CLI's tool");
});

test("update puts back a dropped Skill's changed copy an earlier run left moved aside, and keeps it", async () => {
  const m = await setUpAt("1.0.0", V1);
  await writeFile(join(m.copyOf("tracker-old"), "notes.md"), "my own notes");
  const aside = join(m.home, `.agents/skills/.tracker-old-old-${LEFT}`);
  await rename(m.copyOf("tracker-old"), aside);
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: {
      kept: [m.copyOf("tracker-old")],
      leftovers: { restore: [{ aside, path: m.copyOf("tracker-old") }], delete: [] },
    },
  });
  expect(await readFile(join(m.copyOf("tracker-old"), "notes.md"), "utf8")).toBe("my own notes");
  expect(await isGone(aside)).toBe(true);
});

test("update stopped while removing the link of a dropped Skill whose changed copy it keeps removes the link on a re-run", async () => {
  const m = await setUpAt("1.0.0", V1);
  await writeFile(join(m.copyOf("tracker-old"), "notes.md"), "my own notes");
  m.release("2.0.0", V2);
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (String(from) === m.linkOf("tracker-old")) throw denied("rename");
    return actual.rename(from, to);
  });
  expect((await runOn(m, ["update"])).error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: { remove: [{ name: "tracker-old", paths: [m.linkOf("tracker-old")] }] },
  });
  expect(await isGone(m.linkOf("tracker-old"))).toBe(true);
  expect(await readFile(join(m.copyOf("tracker-old"), "notes.md"), "utf8")).toBe("my own notes");
});

test("setup puts back a link to the recorded copy that a stopped run moved aside before recording it, and replaces it", async () => {
  const m = await machine();
  const actual = await fsActual();
  let placed = false;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (placed) throw denied("rename");
    await actual.rename(from, to);
    placed = String(to) === m.linkOf("tool");
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);
  const aside = join(m.home, `.claude/skills/.tool-old-${LEFT}`);
  await rename(m.linkOf("tool"), aside);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: { leftovers: { restore: [{ aside, path: m.linkOf("tool") }] }, overwritten: [] },
  });
  expect(await readdir(join(m.home, ".claude/skills"))).toEqual(["tool"]);
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

const DEFERRED = {
  deferred: true,
  add: [],
  adopt: [],
  replace: [],
  remove: [],
  kept: [],
  overwritten: [],
} as const;

test.each(["setup", "update"])(
  "%s with a copy left moved aside and a release declaring an invalid Skill puts the copy back, then fails as SKILL_INVALID, and --dry-run defers without reading the release's Skills",
  async (command) => {
    const m = await setUpAt("1.0.0", [SKILL]);
    await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
    const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
    await rename(m.copyOf("tool"), aside);
    m.release("1.1.0", ["../tool"]);
    const leftovers = { restore: [{ aside, path: m.copyOf("tool") }], delete: [] };

    const planned = await runOn(m, [command, "--dry-run"]);
    expect(planned.exitCode).toBe(0);
    expect(planned.data).toMatchObject({ skills: { ...DEFERRED, leftovers } });
    expect(await isGone(m.copyOf("tool"))).toBe(true);
    expect(await readFile(join(aside, "notes.md"), "utf8")).toBe("my own notes");

    const installs = m.calls.filter(isInstall).length;
    const r = await runOn(m, [command]);
    expect(r.error?.code).toBe("SKILL_INVALID");
    expect(r.error?.details).toEqual({ issues: [expect.stringContaining('"../tool"')] });
    expect(m.calls.filter(isInstall).length).toBe(installs);
    expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
  },
);

const RUNNING_TARGETS = [
  ["setup", "through the Setup Line", (m: Machine) => m.npxCache()],
  [
    "update",
    "from the global install",
    async (m: Machine) => {
      await m.installTo(m.packageDir, { version: "1.1.0", skills: ["../tool"] });
      return m.packageDir;
    },
  ],
] as const;

test.each(RUNNING_TARGETS)(
  "%s %s, its running version the release declaring an invalid Skill, with a copy left moved aside, puts the copy back, then fails as SKILL_INVALID, and --dry-run defers",
  async (command, _, running) => {
    const m = await setUpAt("1.0.0", [SKILL]);
    await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
    const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
    await rename(m.copyOf("tool"), aside);
    m.release("1.1.0", ["../tool"]);
    const packageDir = await running(m);
    const leftovers = { restore: [{ aside, path: m.copyOf("tool") }], delete: [] };

    const planned = await runOn(m, [command, "--dry-run"], {}, packageDir);
    expect(planned.exitCode).toBe(0);
    expect(planned.data).toMatchObject({ skills: { ...DEFERRED, leftovers } });
    expect(await readFile(join(aside, "notes.md"), "utf8")).toBe("my own notes");

    const installs = m.calls.filter(isInstall).length;
    const r = await runOn(m, [command], {}, packageDir);
    expect(r.error?.code).toBe("SKILL_INVALID");
    expect(r.error?.details).toEqual({ issues: [expect.stringContaining('"../tool"')] });
    expect(m.calls.filter(isInstall).length).toBe(installs);
    expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
  },
);

test("update puts back a declared Skill's changed copy an earlier run left moved aside, replaces it and lists it as overwritten, and --dry-run lists the restore and defers the plan", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
  const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
  await rename(m.copyOf("tool"), aside);
  m.release("1.1.0", [SKILL]);
  const leftovers = { restore: [{ aside, path: m.copyOf("tool") }], delete: [] };

  const planned = await runOn(m, ["update", "--dry-run"]);
  expect(planned.error).toBeUndefined();
  expect(planned.data).toMatchObject({ skills: { ...DEFERRED, leftovers } });
  expect(await isGone(m.copyOf("tool"))).toBe(true);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: { deferred: false, overwritten: [m.copyOf("tool")], leftovers },
  });
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
});

const moveAsideBoth = async (m: Machine, name: string): Promise<void> => {
  await rename(m.copyOf(name), join(m.home, `.agents/skills/.${name}-old-${LEFT}`));
  await rename(m.linkOf(name), join(m.home, `.claude/skills/.${name}-old-${LEFT}`));
};

const relink = async (m: Machine, name: string, target: string): Promise<void> => {
  await rm(m.linkOf(name));
  await symlink(target, m.linkOf(name), "dir");
};

testWithPhysicalSymlinks(
  "update puts back a declared Skill's changed copy and its link through a symlinked folder, both left moved aside, then replaces the copy and lists it as overwritten, and --dry-run defers the plan",
  async () => {
    const m = await setUpAt("1.0.0", [SKILL]);
    const links = join(m.home, ".claude/skills");
    const deep = join(m.home, "elsewhere/deep");
    await mkdir(deep, { recursive: true });
    await symlink(deep, join(links, "alias"), "dir");
    await relink(m, "tool", "alias/../../.agents/skills/tool");
    await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
    await moveAsideBoth(m, "tool");
    m.release("1.1.0", [SKILL]);
    const leftovers = {
      restore: expect.arrayContaining([
        { aside: join(m.home, `.agents/skills/.tool-old-${LEFT}`), path: m.copyOf("tool") },
        { aside: join(links, `.tool-old-${LEFT}`), path: m.linkOf("tool") },
      ]),
      delete: [],
    };

    const planned = await runOn(m, ["update", "--dry-run"]);
    expect(planned.error).toBeUndefined();
    expect(planned.data).toMatchObject({ skills: { ...DEFERRED, leftovers } });
    expect(await isGone(m.copyOf("tool"))).toBe(true);
    expect(await isGone(m.linkOf("tool"))).toBe(true);

    const r = await runOn(m, ["update"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { overwritten: [m.copyOf("tool")], leftovers } });
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
    expect((await readdir(links)).toSorted()).toEqual(["alias", "tool"]);
  },
);

const refusesBeforeInstalling = async (m: Machine, args: string[], path: string) => {
  const installs = m.calls.filter(isInstall).length;
  const r = await runOn(m, args);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path });
  expect(m.calls.filter(isInstall).length).toBe(installs);
};

testWithPhysicalSymlinks(
  "update puts back a copy and its link through a symlink inside the copy that leads elsewhere, then refuses the link before installing",
  async () => {
    const m = await setUpAt("1.0.0", [SKILL]);
    const elsewhere = join(m.home, "elsewhere/deep");
    await mkdir(elsewhere, { recursive: true });
    await symlink(elsewhere, join(m.copyOf("tool"), "alias"), "dir");
    await relink(m, "tool", "../../.agents/skills/tool/alias/..");
    await moveAsideBoth(m, "tool");
    m.release("1.1.0", [SKILL]);

    expect((await runOn(m, ["update", "--dry-run"])).data).toMatchObject({ skills: DEFERRED });
    await refusesBeforeInstalling(m, ["update"], m.linkOf("tool"));
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
    expect(await readlink(m.linkOf("tool"))).toBe("../../.agents/skills/tool/alias/..");
  },
);

test("update puts back a copy and a link pointing at its moved-aside name, then refuses the link, which now dangles, before installing", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await rename(m.copyOf("tool"), join(m.home, `.agents/skills/.tool-old-${LEFT}`));
  await relink(m, "tool", `../../.agents/skills/.tool-old-${LEFT}`);
  m.release("1.1.0", [SKILL]);

  await refusesBeforeInstalling(m, ["update"], m.linkOf("tool"));
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
});

const chainThroughAlias = async (m: Machine, name: string): Promise<void> => {
  await symlink(`../../.agents/skills/${name}`, join(m.home, ".claude/skills/alias"), "dir");
  await relink(m, name, "alias");
  await moveAsideBoth(m, name);
};

test("update puts back a declared Skill's copy and its link through another link to it, both left moved aside, and replaces them", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await chainThroughAlias(m, "tool");
  m.release("1.1.0", [SKILL]);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [] } });
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

test("update puts back a dropped Skill's copy and its link through another link to it, both left moved aside, and removes them", async () => {
  const m = await setUpAt("1.0.0", V1);
  await chainThroughAlias(m, "tracker-old");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: {
      remove: [{ name: "tracker-old", paths: [m.linkOf("tracker-old"), m.copyOf("tracker-old")] }],
      kept: [],
    },
  });
  expect(await isGone(m.linkOf("tracker-old"))).toBe(true);
  expect(await isGone(m.copyOf("tracker-old"))).toBe(true);
});

test("update --dry-run with only moved-aside folders to delete lists them and defers the plan", async () => {
  const m = await setUpAt("1.0.0", V1);
  const beside = join(m.home, `.agents/skills/.tracker-old-${LEFT}`);
  await theirFolder(beside, "moved aside earlier");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: { ...DEFERRED, leftovers: { restore: [], delete: [beside] } },
  });
  expect(await skillText(beside)).toBe("moved aside earlier");
});

test("update --dry-run at the installed version with a moved-aside copy to put back defers the plan", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
  await rename(m.copyOf("tool"), aside);

  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    upToDate: true,
    skills: {
      ...DEFERRED,
      leftovers: { restore: [{ aside, path: m.copyOf("tool") }], delete: [] },
    },
  });
});

test("update at the installed and recorded version puts back a changed copy left moved aside, keeps it as it is, and installs nothing, after --dry-run defers the plan", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
  const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
  await rename(m.copyOf("tool"), aside);
  const leftovers = { restore: [{ aside, path: m.copyOf("tool") }], delete: [] };
  const installs = m.calls.filter(isInstall).length;

  const planned = await runOn(m, ["update", "--dry-run"]);
  expect(planned.error).toBeUndefined();
  expect(planned.data).toMatchObject({ upToDate: true, skills: { ...DEFERRED, leftovers } });

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ upToDate: true, skills: { overwritten: [], leftovers } });
  expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
  expect(m.calls.filter(isInstall).length).toBe(installs);
});

testWithPhysicalSymlinks(
  "update deletes a moved-aside folder a link goes through, then refuses the link, which now dangles, before installing",
  async () => {
    const m = await setUpAt("1.0.0", [SKILL]);
    const beside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
    await theirFolder(beside, "moved aside earlier");
    await relink(m, "tool", `../../.agents/skills/.tool-old-${LEFT}/../tool`);
    m.release("1.1.0", [SKILL]);

    const planned = await runOn(m, ["update", "--dry-run"]);
    expect(planned.error).toBeUndefined();
    expect(planned.data).toMatchObject({
      skills: { ...DEFERRED, leftovers: { restore: [], delete: [beside] } },
    });

    await refusesBeforeInstalling(m, ["update"], m.linkOf("tool"));
    expect(await isGone(beside)).toBe(true);
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  },
);

test("update puts back a declared Skill's unchanged copy an earlier run left moved aside, then replaces it", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
  await rename(m.copyOf("tool"), aside);
  m.release("1.1.0", [SKILL]);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [] } });
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
});

test("update --dry-run lists what it would put back and delete beside recorded Skills, defers the plan, and changes nothing", async () => {
  const m = await setUpAt("1.0.0", V1);
  const skills = join(m.home, ".agents/skills");
  const aside = join(skills, `.tracker-old-old-${LEFT}`);
  const beside = join(skills, `.tracker-old-${LEFT}`);
  const staged = join(skills, `.tracker-new-${LEFT}`);
  await rename(m.copyOf("tracker-old"), aside);
  await theirFolder(beside, "moved aside earlier");
  await theirFolder(staged, "staged earlier");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: {
      ...DEFERRED,
      leftovers: {
        restore: [{ aside, path: m.copyOf("tracker-old") }],
        delete: [beside],
      },
    },
  });
  expect(await isGone(m.copyOf("tracker-old"))).toBe(true);
  expect((await readdir(skills)).toSorted()).toEqual(
    [
      `.tracker-new-${LEFT}`,
      `.tracker-old-${LEFT}`,
      `.tracker-old-old-${LEFT}`,
      "tracker",
    ].toSorted(),
  );
});

test("of several moved-aside copies of a missing Skill, update puts back the last modified, not the first or last by name, and deletes the rest", async () => {
  const m = await setUpAt("1.0.0", V1);
  const skills = join(m.home, ".agents/skills");
  await rm(m.copyOf("tracker-old"), { recursive: true });
  const dated: [string, string, Date][] = [
    [LEFT, "my oldest tracker-old", new Date("2026-01-01T00:00:00Z")],
    [MIDDLE, "my newest tracker-old", new Date("2026-06-01T00:00:00Z")],
    [LAST, "my older tracker-old", new Date("2026-03-01T00:00:00Z")],
  ];
  for (const [id, text, time] of dated) {
    const path = join(skills, `.tracker-old-old-${id}`);
    await theirFolder(path, text);
    await utimes(path, time, time);
  }
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(m.copyOf("tracker-old"))).toBe("my newest tracker-old");
  expect((await readdir(skills)).toSorted()).toEqual(["tracker", "tracker-admin", "tracker-old"]);
});

test("setup leaves folders whose names only start like a staged or moved-aside copy's", async () => {
  const m = await machine();
  const notes = join(m.home, ".agents/skills/.tool-new-notes");
  const drafts = join(m.home, ".agents/skills/.tool-old-drafts");
  await theirFolder(notes, "my notes");
  await theirFolder(drafts, "my drafts");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await skillText(notes)).toBe("my notes");
  expect(await skillText(drafts)).toBe("my drafts");
});

testDenyingByMode(
  "a moved-aside copy that cannot be deleted is left and logged, and the record claims the new copy",
  async () => {
    const m = await setUpAt(
      "1.0.0",
      [SKILL],
      {},
      {
        afterInstall: async (dir) => {
          await mkdir(join(dir, SKILL, "sub"));
          await writeFile(join(dir, SKILL, "sub", "file.md"), "a file");
        },
      },
    );
    const sub = join(m.copyOf("tool"), "sub");
    await chmod(sub, 0o555);
    m.release("1.1.0", [SKILL]);

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    const aside = (await readdir(join(m.home, ".agents/skills"))).filter((entry) =>
      entry.startsWith(".tool-old-"),
    );
    expect(aside).toHaveLength(1);
    await chmod(join(m.home, ".agents/skills", aside[0] ?? "", "sub"), 0o755);
    expect(r.stderr).toContain(join(m.home, ".agents/skills", aside[0] ?? ""));
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");

    expect((await runOn(m, ["setup"])).error).toBeUndefined();
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
  },
);

test("setup restores a deleted copy and its link, which dangled meanwhile", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await rm(m.copyOf("tool"), { recursive: true });

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.0.0");
});

test("setup fails as SKILL_INVALID when the registry's agentcli field is JSON of the wrong shape", async () => {
  const m = await machine({
    answer: (args) =>
      args.includes("agentcli") ? { code: 0, stdout: '{"skills":123}\n', stderr: "" } : undefined,
  });
  const r = await runOn(m, ["setup", "--dry-run"]);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({ issues: [expect.stringContaining("skills")] });
});

test("setup refuses two links folders that are one folder, and installs nothing", async () => {
  const m = await machine();
  await mkdir(join(m.home, "a"), { recursive: true });
  await symlink(join(m.home, "a"), join(m.home, "b"), "dir");
  const r = await runOn(m, ["setup"], { links: ["~/a", "~/b"] });
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toContain(join(m.home, "b"));
  expect(m.calls.some(isInstall)).toBe(false);
});

test("a relative CLAUDE_CONFIG_DIR is a usage error before any npm call", async () => {
  const m = await machine();
  for (const command of ["setup", "update"]) {
    const r = await runOn(m, [command], {}, m.packageDir, {
      ...m.env,
      CLAUDE_CONFIG_DIR: "claude",
    });
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("ENV_INVALID");
  }
  expect(m.calls).toEqual([]);
});

test("update drops from the record a Skill whose copy and links are already gone", async () => {
  const m = await setUpAt("1.0.0", V1);
  await rm(m.copyOf("tracker-old"), { recursive: true });
  await rm(m.linkOf("tracker-old"));
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(await readJson(m.recordPath)).not.toHaveProperty(["skills", "tracker-old"]);
});

test("setup copies what a symlink inside a Skill points to, so the copy never reaches back into the package", async () => {
  const m = await machine();
  const withLinkedFile = async (args: readonly string[]) => {
    const outcome = await m.npm(args);
    if (isInstall(args)) {
      await writeFile(join(m.packageDir, "README.md"), "the package's readme");
      await symlink("../../README.md", join(m.packageDir, SKILL, "readme.md"));
    }
    return outcome;
  };
  const r = await cliOf(m, {}, await m.npxCache()).run(["setup"], {
    env: m.env,
    resources: [replace(npm, withLinkedFile)],
  });
  expect(r.error).toBeUndefined();
  const copied = join(m.copyOf("tool"), "readme.md");
  expect((await lstat(copied)).isFile()).toBe(true);
  expect(await readFile(copied, "utf8")).toBe("the package's readme");
});

test("SKILL_CONFLICT over an unrecorded copy names it and says to move it aside", async () => {
  const m = await machine();
  await theirFolder(m.copyOf("tool"), "my own tool");
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.hint).toBe(
    `\`${m.copyOf("tool")}\` is in the way: move it aside if it is an older copy of this Skill or holds changes you do not need, then re-run \`tool setup\``,
  );
  expect(await skillText(m.copyOf("tool"))).toBe("my own tool");
});

test.each([
  ["over an earlier copy, puts the earlier copy back", "1.0.0"],
  ["of a new copy, deletes it", null],
])("a record write that fails after a placement %s, so a re-run succeeds", async (_, earlier) => {
  const m =
    earlier === null
      ? await machine({ installed: "1.1.0", latest: "1.1.0" })
      : await setUpAt(earlier, [SKILL]);
  m.release("1.1.0", [SKILL]);
  const actual = await fsActual();
  let writes = 0;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (String(to) === m.recordPath && ++writes === 2) throw denied("rename");
    return actual.rename(from, to);
  });

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);
  if (earlier === null) expect(await isGone(m.copyOf("tool"))).toBe(true);
  else expect(await skillText(m.copyOf("tool"))).toBe(`skill of ${earlier}`);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(earlier === null ? [] : ["tool"]);

  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});
