import { mkdir, readdir, readFile, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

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
