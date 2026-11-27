import { mkdir, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import type { RunResult } from "../../src/index.ts";
import type { GlobalSetupOptions } from "../../src/setup/index.ts";
import {
  isGone,
  isInstall,
  type Machine,
  machine,
  runOn,
  SKILL,
  setUpAt,
  skillText,
} from "./machine.ts";

const refusedBeforeInstall = async (
  m: Machine,
  options: GlobalSetupOptions = {},
  env: Readonly<Record<string, string>> = m.env,
): Promise<RunResult> => {
  const packageDir = await m.npxCache();
  const planned = await runOn(m, ["setup", "--dry-run"], options, packageDir, env);
  const r = await runOn(m, ["setup"], options, packageDir, env);
  expect(planned.exitCode).toBe(r.exitCode);
  expect(planned.error).toEqual(r.error);
  expect(m.calls.filter(isInstall)).toHaveLength(0);
  expect(await isGone(m.recordPath)).toBe(true);
  return r;
};

test("setup refuses a $CLAUDE_CONFIG_DIR/skills that is a regular file as SKILL_CONFLICT before npm install", async () => {
  const m = await machine();
  const skills = join(m.home, ".claude", "skills");
  await mkdir(join(m.home, ".claude"));
  await writeFile(skills, "not a folder");
  const r = await refusedBeforeInstall(m);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: skills });
  expect(await isGone(join(m.home, ".agents"))).toBe(true);
});

test("setup refuses a $CLAUDE_CONFIG_DIR/skills that is a dangling symlink as SKILL_CONFLICT, saying to create its target or remove it", async () => {
  const m = await machine();
  const skills = join(m.home, ".claude", "skills");
  const target = join(m.root, "elsewhere", "skills");
  await mkdir(join(m.home, ".claude"));
  await symlink(target, skills, "dir");
  const r = await refusedBeforeInstall(m);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: skills });
  expect(r.error?.hint).toContain("create the folder");
  expect(r.error?.hint).toContain("remove the link");
  expect(await isGone(target)).toBe(true);
});

test("setup refuses a links folder with a regular file above it as SKILL_CONFLICT naming that file", async () => {
  const m = await machine();
  await writeFile(join(m.home, "x"), "not a folder");
  const r = await refusedBeforeInstall(m, { links: ["~/x/y/skills"] });
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: join(m.home, "x") });
  expect(await isGone(join(m.home, ".agents"))).toBe(true);
});

test.each([
  ["a symlink to itself", (copyRoot: string) => symlink("skills", copyRoot, "dir")],
  ["a regular file", (copyRoot: string) => writeFile(copyRoot, "not a folder")],
])("setup refuses a copy root that is %s as SKILL_CONFLICT naming it", async (_, prepare) => {
  const m = await machine();
  const copyRoot = join(m.home, ".agents", "skills");
  await mkdir(join(m.home, ".agents"));
  await prepare(copyRoot);
  const r = await refusedBeforeInstall(m);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: copyRoot });
  expect(await isGone(join(m.home, ".claude"))).toBe(true);
});

test.each([
  ["is a regular file", ""],
  ["lies under a regular file", "nested/config"],
])(
  "setup refuses a CLAUDE_CONFIG_DIR that %s as ENV_INVALID, never printing its value",
  async (_, below) => {
    const m = await machine();
    const file = join(m.root, "claude-config-file");
    await writeFile(file, "not a folder");
    const r = await refusedBeforeInstall(m, {}, { ...m.env, CLAUDE_CONFIG_DIR: join(file, below) });
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("ENV_INVALID");
    expect(r.error?.message).toContain("CLAUDE_CONFIG_DIR");
    expect(r.error?.details).toEqual({ missing: [], invalid: ["CLAUDE_CONFIG_DIR"] });
    expect(r.stdout + r.stderr).not.toContain("claude-config-file");
    expect(await isGone(join(m.home, ".agents"))).toBe(true);
  },
);

test("setup refuses a $CLAUDE_CONFIG_DIR/skills symlink whose target lies under a file like a dangling one", async () => {
  const m = await machine();
  const skills = join(m.home, ".claude", "skills");
  const file = join(m.root, "x");
  await writeFile(file, "not a folder");
  await mkdir(join(m.home, ".claude"));
  await symlink(join(file, "missing"), skills, "dir");
  const r = await refusedBeforeInstall(m);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: skills });
  expect(r.error?.hint).toContain("point the link at a folder");
  expect(r.error?.hint).toContain("remove the link");
});

test("setup refuses a ~/.claude that is a regular file, with CLAUDE_CONFIG_DIR unset, as ENV_INVALID, never printing its path", async () => {
  const m = await machine();
  const config = join(m.home, ".claude");
  await writeFile(config, "not a folder");
  const r = await refusedBeforeInstall(m);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("ENV_INVALID");
  expect(r.error?.details).toEqual({ missing: [], invalid: ["CLAUDE_CONFIG_DIR"] });
  expect(r.stdout + r.stderr).not.toContain(config);
});

test.each([
  [
    "~/.claude/skills is a regular file",
    ".claude/skills",
    (path: string) => writeFile(path, "not a folder"),
  ],
  [
    "~/.agents/skills is a symlink to itself",
    ".agents/skills",
    (path: string) => symlink("skills", path, "dir"),
  ],
])(
  "update with no skills.json and nothing to adopt refuses, with and without --dry-run, before npm install, when %s",
  async (_, below, prepare) => {
    const m = await machine();
    const path = join(m.home, below);
    await mkdir(join(path, ".."), { recursive: true });
    await prepare(path);
    for (const argv of [["update", "--dry-run"], ["update"]]) {
      const r = await runOn(m, argv);
      expect(r.exitCode).toBe(1);
      expect(r.error?.code).toBe("SKILL_CONFLICT");
      expect(r.error?.details).toEqual({ path });
    }
    expect(m.calls.filter(isInstall)).toHaveLength(0);
    expect(await isGone(m.recordPath)).toBe(true);
  },
);

const LEFT = "0b9f3c2e-1d4a-4c8e-9f7a-2b6d8e1c5a3f";

test.each(["setup", "update"])(
  "%s with a moved-aside copy left over refuses a links folder that is a file before restoring the copy, with and without --dry-run",
  async (command) => {
    const m = await setUpAt("1.0.0", [SKILL]);
    m.release("1.1.0", [SKILL]);
    const aside = join(m.home, `.agents/skills/.tool-old-${LEFT}`);
    await rename(m.copyOf("tool"), aside);
    const skills = join(m.home, ".claude", "skills");
    await rm(skills, { recursive: true });
    await writeFile(skills, "not a folder");
    const installs = m.calls.filter(isInstall).length;
    const packageDir = command === "setup" ? await m.npxCache() : m.packageDir;
    for (const argv of [[command, "--dry-run"], [command]]) {
      const r = await runOn(m, argv, {}, packageDir);
      expect(r.exitCode).toBe(1);
      expect(r.error?.code).toBe("SKILL_CONFLICT");
      expect(r.error?.details).toEqual({ path: skills });
    }
    expect(m.calls.filter(isInstall)).toHaveLength(installs);
    expect(await readdir(join(m.home, ".agents/skills"))).toEqual([`.tool-old-${LEFT}`]);
    expect(await skillText(aside)).toBe("skill of 1.0.0");
  },
);

test("setup refuses a $CLAUDE_CONFIG_DIR/skills that is a symlink to a file as SKILL_CONFLICT naming the link", async () => {
  const m = await machine();
  const skills = join(m.home, ".claude", "skills");
  const file = join(m.root, "a-file");
  await writeFile(file, "not a folder");
  await mkdir(join(m.home, ".claude"));
  await symlink(file, skills, "file");
  const r = await refusedBeforeInstall(m);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: skills });
  expect(r.error?.hint).toContain("move it aside");
});

test("setup refuses a links folder in the way before it calls npm", async () => {
  const m = await machine();
  await writeFile(join(m.home, "x"), "not a folder");
  const r = await refusedBeforeInstall(m, { links: ["~/x/skills"] });
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(m.calls).toEqual([]);
});

test("setup with a links folder in the way and invalid Skills of its own fails on the links folder", async () => {
  const m = await machine();
  await writeFile(join(m.home, "x"), "not a folder");
  const running = await m.npxCache();
  await rm(join(running, "skills/tool/SKILL.md"));
  await mkdir(join(running, "skills/tool/SKILL.md"));
  for (const argv of [["setup", "--dry-run"], ["setup"]]) {
    const r = await runOn(m, argv, { links: ["~/x/skills"] }, running);
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: join(m.home, "x") });
  }
  expect(m.calls).toEqual([]);
});

test("update with skills.json at the version it runs passes with a links folder in the way", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.home, "x"), "not a folder");
  for (const argv of [["update", "--dry-run"], ["update"]]) {
    const r = await runOn(m, argv, { links: ["~/x/skills"] });
    expect(r.error).toBeUndefined();
  }
});

test("update syncing a new version's Skills refuses a links folder in the way before reading them", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL, "skills/.."]);
  await writeFile(join(m.home, "x"), "not a folder");
  const earlier = m.calls.length;
  for (const argv of [["update", "--dry-run"], ["update"]]) {
    const r = await runOn(m, argv, { links: ["~/x/skills"] });
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: join(m.home, "x") });
  }
  const calls = m.calls.slice(earlier);
  expect(calls.filter((args) => args.includes("agentcli") || isInstall(args))).toEqual([]);
});
