import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  cliOf,
  isInstall,
  machine,
  REGISTRY_FLAG,
  runOn,
  SCOPED,
  scratch,
  writePackage,
} from "./machine.ts";

const NO_SKILL_CHANGES = { add: [], replace: [], remove: [], kept: [] };

test("update --dry-run shows what it would install and installs nothing", async () => {
  const m = await machine();
  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({
    package: "@acme/tool",
    from: "1.0.0",
    latest: "1.1.0",
    prefix: m.prefix,
    registry: "https://npm.acme.dev/",
    upToDate: false,
    skills: NO_SKILL_CHANGES,
  });
  expect(r.dryRun).toEqual({ command: "tool update" });
  expect(m.calls.some(isInstall)).toBe(false);
});

test("update installs the latest version globally from the package's registry", async () => {
  const m = await machine();
  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(m.calls.every((args) => args.includes(REGISTRY_FLAG))).toBe(true);
});

test("update refuses a package that is not the npm global install, with the Setup Line as hint", async () => {
  const m = await machine();
  const elsewhere = join(await scratch(), "clone");
  await writePackage(elsewhere, { ...SCOPED, version: "1.0.0" });
  const r = await runOn(m, ["update"], {}, elsewhere);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "NOT_GLOBAL_INSTALL",
    hint: `npx -y ${REGISTRY_FLAG} @acme/tool@latest setup`,
  });
  expect(r.error?.message).toContain(elsewhere);
  expect(m.calls.some(isInstall)).toBe(false);
});

test("update refuses a global install that is a symlink, as from npm link", async () => {
  const m = await machine();
  const clone = join(await scratch(), "clone");
  await writePackage(clone, { ...SCOPED, version: "1.0.0" });
  await rm(m.packageDir, { recursive: true });
  await symlink(clone, m.packageDir, "junction");
  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error?.code).toBe("NOT_GLOBAL_INSTALL");
});

test.each([
  ["on", "1.2.0", "1.2.0"],
  ["ahead of", "1.10.0", "1.9.0"],
  ["a release ahead of the prerelease", "2.0.0", "2.0.0-beta.3"],
  ["a prerelease ahead of the prerelease", "2.0.0-beta.10", "2.0.0-beta.9"],
])("update %s latest changes nothing and says so", async (_, installed, latest) => {
  const m = await machine({ installed, latest });
  const r = await runOn(m, ["update"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({
    from: installed,
    latest,
    upToDate: true,
    skills: NO_SKILL_CHANGES,
  });
  expect(m.calls.some(isInstall)).toBe(false);
});

test("update installs a release over its own prerelease", async () => {
  const m = await machine({ installed: "2.0.0-beta.3", latest: "2.0.0" });
  const r = await runOn(m, ["update"]);
  expect(r.data).toMatchObject({ upToDate: false });
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@2.0.0", REGISTRY_FLAG]);
});

test("update declares setup's variables and Error Codes, and NOT_GLOBAL_INSTALL", async () => {
  const m = await machine();
  const commands = cliOf(m).schema().commands;
  const setup = commands.find(({ command }) => command === "setup");
  const update = commands.find(({ command }) => command === "update");
  expect(setup?.errors).toHaveProperty("NPM_FAILED");
  expect(update?.env).toEqual(setup?.env);
  expect(update?.errors).toEqual({
    ...setup?.errors,
    NOT_GLOBAL_INSTALL: { exitCode: 2, description: expect.stringContaining("global install") },
  });
});
