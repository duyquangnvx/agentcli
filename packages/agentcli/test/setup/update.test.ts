import { existsSync } from "node:fs";
import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, replace } from "../../src/index.ts";
import { globalSetup, npm } from "../../src/setup/index.ts";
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

const isView = (args: readonly string[]): boolean => args[0] === "view";

const NO_SKILL_CHANGES = {
  add: [],
  adopt: [],
  replace: [],
  remove: [],
  kept: [],
  overwritten: [],
  leftovers: { restore: [], delete: [] },
  deferred: false,
};

const CHANGELOG = "CHANGELOG.md";

const Declaring = z.looseObject({
  files: z.array(z.string()),
  agentcli: z.record(z.string(), z.unknown()),
});

const declareChangelog = async (dir: string): Promise<void> => {
  const path = join(dir, "package.json");
  const manifest = Declaring.parse(JSON.parse(await readFile(path, "utf8")));
  await writeFile(
    path,
    JSON.stringify({
      ...manifest,
      files: [...manifest.files, CHANGELOG],
      agentcli: { ...manifest.agentcli, changelog: CHANGELOG },
    }),
  );
  await writeFile(join(dir, CHANGELOG), "# Changelog\n");
};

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
    changelog: null,
  });
  expect(r.dryRun).toEqual({ command: "tool update" });
  expect(m.calls.some(isInstall)).toBe(false);
});

test("update refuses a latest version whose agentcli field on the registry declares an invalid docs folder, and installs nothing", async () => {
  const m = await machine({
    answer: (args) =>
      isView(args) && args.includes("agentcli")
        ? { code: 0, stdout: '{"skills":[],"docs":5}\n', stderr: "" }
        : undefined,
  });
  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({ issues: [expect.stringMatching(/^agentcli\.docs: /)] });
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

test("createCli's registry makes update install from that registry instead of publishConfig.registry", async () => {
  const m = await machine({ manifest: { registry: "https://git.acme.dev/npm/" } });
  const cli = createCli({
    name: "tool",
    packageFrom: m.packageDir,
    registry: "https://npm.acme.dev/",
    commands: { ...globalSetup() },
  });
  const r = await cli.run(["update"], { env: m.env, resources: [replace(npm, m.npm)] });
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ registry: "https://npm.acme.dev/" });
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(m.calls.every((args) => args.includes(REGISTRY_FLAG))).toBe(true);
});

test("update names the changelog of the version it installs", async () => {
  const m = await machine({ afterInstall: declareChangelog });
  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ latest: "1.1.0", changelog: join(m.packageDir, CHANGELOG) });
});

test("update names no changelog when the version it installs drops it", async () => {
  const m = await machine();
  await declareChangelog(m.packageDir);
  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ latest: "1.1.0", changelog: null });
});

test("update --dry-run names no changelog, since nothing new is on disk", async () => {
  const m = await machine({ afterInstall: declareChangelog });
  await declareChangelog(m.packageDir);
  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ changelog: null });
});

test("setup's output names no changelog", async () => {
  const m = await machine({ afterInstall: declareChangelog });
  await declareChangelog(m.packageDir);
  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).not.toHaveProperty("changelog");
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
  expect(m.calls.map(([command]) => command)).toEqual(["exec"]);
});

test("update refuses a global install that is a symlink, as from npm link", async () => {
  const m = await machine();
  const clone = join(await scratch(), "clone");
  await writePackage(clone, { ...SCOPED, version: "1.0.0" });
  await rm(m.packageDir, { recursive: true });
  await symlink(clone, m.packageDir, "junction");
  for (const argv of [["update", "--dry-run"], ["update"]]) {
    const r = await runOn(m, argv);
    expect(r.error?.code).toBe("NOT_GLOBAL_INSTALL");
  }
  expect(m.calls.some(isInstall)).toBe(false);
});

test.each([
  ["on", "1.2.0", "1.2.0"],
  ["ahead of", "1.10.0", "1.9.0"],
  ["a release ahead of the prerelease", "2.0.0", "2.0.0-beta.3"],
  ["a prerelease ahead of the prerelease", "2.0.0-beta.10", "2.0.0-beta.9"],
  [
    "a prerelease whose number is past what a double holds, ahead of the",
    "1.0.0-beta.9007199254740993.1",
    "1.0.0-beta.9007199254740992.2",
  ],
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
  expect(setup?.errors).toHaveProperty("SKILL_INVALID");
  expect(update?.env).toEqual(setup?.env);
  expect(update?.errors).toEqual({
    ...setup?.errors,
    NOT_GLOBAL_INSTALL: { exitCode: 2, description: expect.stringContaining("global install") },
  });
});

const caseInsensitive = existsSync(tmpdir().toUpperCase()) && existsSync(tmpdir().toLowerCase());

test.skipIf(!caseInsensitive)(
  "update upgrades a global install whose path npm spells in another case",
  async () => {
    const m = await machine();
    const respelled = m.packageDir.replace(join(m.root, "prefix"), join(m.root, "PREFIX"));
    expect(respelled).not.toBe(m.packageDir);
    const r = await runOn(m, ["update"], {}, respelled);
    expect(r.error).toBeUndefined();
    expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  },
);

test("update where the global folder's path loops on itself fails as NOT_GLOBAL_INSTALL", async () => {
  const m = await machine();
  const elsewhere = join(await scratch(), "clone");
  await writePackage(elsewhere, { ...SCOPED, version: "1.0.0" });
  const globalFolder = join(m.prefix, process.platform === "win32" ? "node_modules" : "lib");
  await rm(globalFolder, { recursive: true });
  await symlink(globalFolder, globalFolder);
  const r = await runOn(m, ["update"], {}, elsewhere);
  expect(r.error?.code).toBe("NOT_GLOBAL_INSTALL");
});

test("update from a running version that is not SemVer fails as INTERNAL before asking the registry", async () => {
  const m = await machine({ installed: "dev" });
  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toContain('"dev"');
  expect(m.calls.some(isView)).toBe(false);
});
