import { chmod, mkdir, readdir, readFile, readlink, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { testDenyingByMode } from "../platform.ts";
import { isGone, isInstall, machine, runOn, SKILL, setUpAt, skillText } from "./machine.ts";

test.each([
  ["the copy folder itself", "~/.agents/skills"],
  ["a folder inside the copy folder", "~/.agents/skills/more"],
])("setup refuses a links folder that is %s, and changes nothing", async (_, folder) => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const r = await runOn(m, ["setup"], { links: [folder] }, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toContain(join(".agents/skills"));
  expect(m.calls.filter(isInstall)).toHaveLength(1);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
});

const symlinkedIntoCopy = async (subfolder: "exists" | "first setup") => {
  const m = subfolder === "exists" ? await setUpAt("1.0.0", [SKILL]) : await machine();
  const target = subfolder === "exists" ? join(m.copyOf("tool"), "sub") : m.copyOf("other");
  await mkdir(subfolder === "exists" ? join(target, "skills") : target, { recursive: true });
  const elsewhere = join(m.root, "elsewhere");
  await mkdir(elsewhere);
  await symlink(target, join(elsewhere, "into"), "dir");
  const config = subfolder === "exists" ? join(elsewhere, "into") : join(elsewhere, "into", "sub");
  const installs = m.calls.filter(isInstall).length;
  const before = subfolder === "exists" ? await readFile(m.recordPath, "utf8") : null;
  const unchanged = async () => {
    expect(m.calls.filter(isInstall)).toHaveLength(installs);
    if (before === null) {
      expect(await readdir(join(m.home, ".agents", "skills"))).toEqual(["other"]);
      expect(await readdir(m.copyOf("other"))).toEqual([]);
      expect(await isGone(m.recordPath)).toBe(true);
    } else {
      expect(await readFile(m.recordPath, "utf8")).toBe(before);
      expect(await readdir(join(m.copyOf("tool"), "sub", "skills"))).toEqual([]);
    }
  };
  return { m, elsewhere, config, unchanged };
};

test.each(["exists", "first setup"] as const)(
  "setup refuses a CLAUDE_CONFIG_DIR whose skills folder is reached through a symlink into a Skill copy (%s) as ENV_INVALID, and changes nothing",
  async (subfolder) => {
    const { m, elsewhere, config, unchanged } = await symlinkedIntoCopy(subfolder);
    m.release("1.1.0", [SKILL]);
    const r = await runOn(m, ["setup"], {}, await m.npxCache(), {
      ...m.env,
      CLAUDE_CONFIG_DIR: config,
    });
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("ENV_INVALID");
    expect(r.error?.message).toContain("CLAUDE_CONFIG_DIR");
    expect(r.error?.hint).toContain("CLAUDE_CONFIG_DIR");
    expect(r.stdout + r.stderr).not.toContain(elsewhere);
    await unchanged();
  },
);

test.each(["exists", "first setup"] as const)(
  "setup refuses a links folder reached through a symlink into a Skill copy (%s) as INTERNAL, and changes nothing",
  async (subfolder) => {
    const { m, config, unchanged } = await symlinkedIntoCopy(subfolder);
    m.release("1.1.0", [SKILL]);
    const folder = join(config, "skills");
    const r = await runOn(m, ["setup"], { links: [folder] }, await m.npxCache());
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("INTERNAL");
    const copyRoot = join(await realpath(m.home), ".agents", "skills");
    expect(r.error?.message).toBe(
      `The Skill links folder ${folder} is ${copyRoot} or lies inside it, where the Skills are copied.`,
    );
    await unchanged();
  },
);

test("setup links relatively from where the links folder really is, when it is reached through a symlink", async () => {
  const m = await machine();
  const deep = join(m.root, "elsewhere/deeper/claude");
  await mkdir(deep, { recursive: true });
  await symlink(deep, join(m.home, ".claude"), "dir");
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

// oxlint-disable-next-line vitest/no-disabled-tests -- Windows resolves ".." in a symlink's target before following the links in it.
const testWithPhysicalSymlinks = test.skipIf(process.platform === "win32");

const refusedQuietly = async (
  prepare: (elsewhere: string) => Promise<void>,
  undo: (elsewhere: string) => Promise<void> = async () => {},
) => {
  const m = await machine();
  const elsewhere = join(m.root, "elsewhere");
  await mkdir(elsewhere);
  await prepare(elsewhere);
  try {
    const r = await runOn(m, ["setup"], {}, await m.npxCache(), {
      ...m.env,
      CLAUDE_CONFIG_DIR: elsewhere,
    });
    expect(r.stdout + r.stderr).not.toContain(elsewhere);
    expect(m.calls.filter(isInstall)).toHaveLength(0);
    return r;
  } finally {
    await undo(elsewhere);
  }
};

const CHAIN_LENGTH = 64;

const chainIn = async (folder: string, end: string): Promise<string> => {
  for (let i = 1; i <= CHAIN_LENGTH; i += 1) {
    await symlink(i === CHAIN_LENGTH ? end : `chain-${i + 1}`, join(folder, `chain-${i}`), "dir");
  }
  return join(folder, "chain-1");
};

test.each([
  ["a symlink loop", (elsewhere: string) => symlink("skills", join(elsewhere, "skills"), "dir")],
  [
    `a chain of ${CHAIN_LENGTH} symlinks`,
    async (elsewhere: string) => {
      const end = join(elsewhere, "end");
      await mkdir(end);
      await symlink(await chainIn(elsewhere, end), join(elsewhere, "skills"), "dir");
    },
  ],
])(
  "setup refuses a CLAUDE_CONFIG_DIR whose skills folder is reached through %s as ENV_INVALID before npm install, never printing its value",
  async (_, prepare) => {
    const r = await refusedQuietly(prepare);
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("ENV_INVALID");
    expect(r.error?.message).toContain("CLAUDE_CONFIG_DIR");
    expect(r.error?.message).toContain("too many symlinks or a symlink loop");
  },
);

test("setup refuses a links folder reached through a symlink loop as INTERNAL before npm install", async () => {
  const m = await machine();
  const elsewhere = join(m.root, "elsewhere");
  await mkdir(elsewhere);
  await symlink("skills", join(elsewhere, "skills"), "dir");
  const folder = join(elsewhere, "skills");
  const r = await runOn(m, ["setup"], { links: [folder] }, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toBe(
    `The Skill links folder ${folder} is reached through too many symlinks or a symlink loop.`,
  );
  expect(m.calls.filter(isInstall)).toHaveLength(0);
});

testDenyingByMode(
  "setup fails WRITE_DENIED over a CLAUDE_CONFIG_DIR it may not read, naming the variable, never its value",
  async () => {
    const r = await refusedQuietly(
      (elsewhere) => chmod(elsewhere, 0o000),
      (elsewhere) => chmod(elsewhere, 0o755),
    );
    expect(r.error?.code).toBe("WRITE_DENIED");
    expect(r.error?.message).toContain("CLAUDE_CONFIG_DIR");
  },
);

testWithPhysicalSymlinks.each([
  ["CLAUDE_CONFIG_DIR", "ENV_INVALID", 2],
  ["links", "INTERNAL", 1],
] as const)(
  "setup refuses a %s folder whose .. follows a symlink out of the copy folder but which it would write inside it, as %s",
  async (source, code, exitCode) => {
    const m = await machine();
    const copyRoot = join(m.home, ".agents", "skills");
    const outside = join(m.root, "outside");
    await mkdir(copyRoot, { recursive: true });
    await mkdir(outside);
    await symlink(outside, join(copyRoot, "hop"), "dir");
    const folder = `${copyRoot}/hop/../nested`;
    const r =
      source === "links"
        ? await runOn(m, ["setup"], { links: [folder] }, await m.npxCache())
        : await runOn(m, ["setup"], {}, await m.npxCache(), {
            ...m.env,
            CLAUDE_CONFIG_DIR: folder,
          });
    expect(r.exitCode).toBe(exitCode);
    expect(r.error?.code).toBe(code);
    expect(m.calls.filter(isInstall)).toHaveLength(0);
    expect(await readdir(copyRoot)).toEqual(["hop"]);
    expect(await readdir(outside)).toEqual([]);
    expect(await isGone(m.recordPath)).toBe(true);
  },
);

testWithPhysicalSymlinks(
  "update keeps a dropped Skill's link that the Operator pointed at an absolute path through a missing folder",
  async () => {
    const m = await setUpAt("1.0.0", [SKILL]);
    const jump = join(m.root, "jump");
    await symlink(m.copyOf("tool"), jump, "dir");
    await rm(m.linkOf("tool"));
    await symlink(`${m.root}/missing/../jump`, m.linkOf("tool"), "dir");
    m.release("2.0.0", []);
    const r = await runOn(m, ["update"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { kept: [m.linkOf("tool")] } });
    expect(await readlink(m.linkOf("tool"))).toBe(`${m.root}/missing/../jump`);
  },
);

test("setup with a relative HOME judges the links folder from where HOME really is", async () => {
  const m = await machine();
  const demo = join(m.root, "demo");
  const cwd = join(demo, "cwd");
  await mkdir(cwd, { recursive: true });
  const before = process.cwd();
  process.chdir(cwd);
  try {
    const folder = join(demo, ".agents", "skills", "nested");
    const r = await runOn(m, ["setup"], { links: [folder] }, await m.npxCache(), {
      ...m.env,
      HOME: "..",
    });
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("INTERNAL");
    expect(m.calls.filter(isInstall)).toHaveLength(0);
    expect(await isGone(join(demo, ".agents"))).toBe(true);
  } finally {
    process.chdir(before);
  }
});

const TOO_LONG_COMPONENT = "x".repeat(256);

// oxlint-disable-next-line vitest/no-disabled-tests -- Windows reports a component too long as ENOENT or EINVAL, never ENAMETOOLONG, so it is only met when the folder is made.
const testWithNameTooLong = test.skipIf(process.platform === "win32");

testWithNameTooLong.each([
  ["CLAUDE_CONFIG_DIR", "ENV_INVALID", 2],
  ["links", "INTERNAL", 1],
] as const)(
  "setup refuses a %s folder with a path component longer than the file system allows as %s before npm install",
  async (source, code, exitCode) => {
    const m = await machine();
    const value = join(m.root, TOO_LONG_COMPONENT);
    const r =
      source === "links"
        ? await runOn(m, ["setup"], { links: [value] }, await m.npxCache())
        : await runOn(m, ["setup"], {}, await m.npxCache(), { ...m.env, CLAUDE_CONFIG_DIR: value });
    expect(r.exitCode).toBe(exitCode);
    expect(r.error?.code).toBe(code);
    expect(m.calls.filter(isInstall)).toHaveLength(0);
    if (source === "links") {
      expect(r.error?.message).toBe(
        `The Skill links folder ${value} has a path component longer than the file system allows.`,
      );
    } else {
      expect(r.error?.message).toContain("CLAUDE_CONFIG_DIR");
      expect(r.stdout + r.stderr).not.toContain(TOO_LONG_COMPONENT);
    }
  },
);
