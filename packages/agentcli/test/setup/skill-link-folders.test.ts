import { chmod, mkdir, readdir, readFile, realpath, symlink } from "node:fs/promises";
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
  const target = join(m.copyOf("tool"), "sub");
  if (subfolder === "exists") await mkdir(target);
  const elsewhere = join(m.root, "elsewhere");
  await mkdir(elsewhere);
  await symlink(target, join(elsewhere, "skills"), "dir");
  const installs = m.calls.filter(isInstall).length;
  const before = subfolder === "exists" ? await readFile(m.recordPath, "utf8") : null;
  const unchanged = async () => {
    expect(m.calls.filter(isInstall)).toHaveLength(installs);
    if (before === null) {
      expect(await isGone(join(m.home, ".agents"))).toBe(true);
      expect(await isGone(m.recordPath)).toBe(true);
    } else {
      expect(await readFile(m.recordPath, "utf8")).toBe(before);
      expect(await readdir(m.copyOf("tool"))).toEqual(["SKILL.md", "sub"]);
    }
  };
  return { m, elsewhere, unchanged };
};

test.each(["exists", "first setup"] as const)(
  "setup refuses a CLAUDE_CONFIG_DIR whose skills folder is a symlink into a Skill copy (subfolder %s) as ENV_INVALID, and changes nothing",
  async (subfolder) => {
    const { m, elsewhere, unchanged } = await symlinkedIntoCopy(subfolder);
    m.release("1.1.0", [SKILL]);
    const r = await runOn(m, ["setup"], {}, await m.npxCache(), {
      ...m.env,
      CLAUDE_CONFIG_DIR: elsewhere,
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
  "setup refuses a links folder that is a symlink into a Skill copy (subfolder %s) as INTERNAL, and changes nothing",
  async (subfolder) => {
    const { m, elsewhere, unchanged } = await symlinkedIntoCopy(subfolder);
    m.release("1.1.0", [SKILL]);
    const folder = join(elsewhere, "skills");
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

testWithPhysicalSymlinks(
  "setup and its dry run refuse a CLAUDE_CONFIG_DIR whose skills folder reaches a Skill copy through a symlink before a .., never printing its value",
  async () => {
    const m = await machine();
    const elsewhere = join(m.root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(join(m.copyOf("other"), "extra"), join(elsewhere, "redirect"), "dir");
    await symlink("redirect/../missing", join(elsewhere, "skills"), "dir");
    const running = await m.npxCache();
    for (const argv of [["setup", "--dry-run"], ["setup"]]) {
      const r = await runOn(m, argv, {}, running, { ...m.env, CLAUDE_CONFIG_DIR: elsewhere });
      expect(r.exitCode).toBe(2);
      expect(r.error?.code).toBe("ENV_INVALID");
      expect(r.stdout + r.stderr).not.toContain(elsewhere);
    }
    expect(m.calls.filter(isInstall)).toHaveLength(0);
    expect(await isGone(join(m.home, ".agents"))).toBe(true);
    expect(await isGone(m.recordPath)).toBe(true);
  },
);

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

test("setup refuses a CLAUDE_CONFIG_DIR whose skills folder is a symlink loop as ENV_INVALID, never printing its value", async () => {
  const r = await refusedQuietly((elsewhere) => symlink("skills", join(elsewhere, "skills")));
  expect(r.error?.code).toBe("ENV_INVALID");
  expect(r.error?.message).toContain("CLAUDE_CONFIG_DIR");
  expect(r.error?.message).toContain("too many symlinks");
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
