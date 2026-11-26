import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import type { RunResult } from "../../src/index.ts";
import type { GlobalSetupOptions } from "../../src/setup/index.ts";
import { isGone, isInstall, type Machine, machine, runOn } from "./machine.ts";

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
