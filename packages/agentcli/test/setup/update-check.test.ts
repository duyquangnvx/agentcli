import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { expect, test } from "vitest";

import { createCli, replace } from "../../src/index.ts";
import { globalSetup, npm } from "../../src/setup/index.ts";
import {
  cliOf,
  heldWhile,
  type Machine,
  machine,
  npmFailure,
  readJson,
  REGISTRY_FLAG,
  runOn,
} from "./machine.ts";

const CHECK = { AGENTCLI_UPDATE_CHECK: "1" };

const checkOn = (m: Machine, env: Readonly<Record<string, string>> = {}) =>
  runOn(m, ["--version"], {}, m.packageDir, { ...m.env, ...CHECK, ...env });

const latestOn = async (m: Machine, env: Readonly<Record<string, string>> = {}) => {
  const r = await runOn(m, ["--version"], {}, m.packageDir, { ...m.env, ...env });
  return r.data;
};

const cachePath = (m: Machine): string => join(m.home, ".cache", "tool", "update-check.json");

const UNKNOWN = { latest: null, upToDate: null };

test("--version gives the latest version an Update Check found, and that the running one is behind", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.1.0" });
  const check = await checkOn(m);
  expect(check.exitCode).toBe(0);
  expect(check.stdout).toBe("");
  expect(await latestOn(m)).toEqual({
    version: "1.0.0",
    docs: null,
    changelog: null,
    latest: "1.1.0",
    upToDate: false,
  });
});

test.each([
  ["the latest", "1.1.0", "1.1.0", true],
  ["ahead of the latest", "2.0.0", "1.1.0", true],
  ["a prerelease of the latest", "1.1.0-rc.1", "1.1.0", false],
])(
  "--version says a running version %s is up to date or not",
  async (_case, installed, latest, upToDate) => {
    const m = await machine({ installed, latest });
    await checkOn(m);
    expect(await latestOn(m)).toMatchObject({ latest, upToDate });
  },
);

test("--version under cli.run with no HOME gives both null, never reading the user's home", async () => {
  const m = await machine();
  await checkOn(m);
  const r = await cliOf(m).run(["--version"], { env: {} });
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject(UNKNOWN);
});

test("--version gives both null before any Update Check", async () => {
  const m = await machine();
  expect(await latestOn(m)).toMatchObject(UNKNOWN);
});

test.each([
  ["CI", { CI: "true" }],
  ["NO_UPDATE_NOTIFIER", { NO_UPDATE_NOTIFIER: "1" }],
])("--version gives both null when %s is set", async (_name, env) => {
  const m = await machine();
  await checkOn(m);
  expect(await latestOn(m, env)).toMatchObject(UNKNOWN);
});

test("an empty CI or NO_UPDATE_NOTIFIER leaves the Update Check on", async () => {
  const m = await machine();
  await checkOn(m);
  expect(await latestOn(m, { CI: "", NO_UPDATE_NOTIFIER: "" })).toMatchObject({
    latest: "1.1.0",
  });
});

test("--version of a CLI that does not mount update gives both null and asks npm nothing", async () => {
  const m = await machine();
  const cli = createCli({ name: "tool", packageFrom: m.packageDir, commands: {} });
  const r = await cli.run(["--version"], {
    env: { ...m.env, ...CHECK },
    resources: [replace(npm, m.npm)],
  });
  expect(r.data).toMatchObject(UNKNOWN);
  expect(m.calls).toEqual([]);
});

test("--version gives both null when the running CLI is not npm's global install", async () => {
  const m = await machine();
  const npx = await m.npxCache();
  await runOn(m, ["--version"], {}, npx, { ...m.env, ...CHECK });
  const r = await runOn(m, ["--version"], {}, npx);
  expect(r.data).toMatchObject(UNKNOWN);
});

test("--version treats a corrupt cache as none", async () => {
  const m = await machine();
  await mkdir(join(m.home, ".cache", "tool"), { recursive: true });
  await writeFile(cachePath(m), "{ not json");
  const r = await runOn(m, ["--version"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject(UNKNOWN);
});

test("--version keeps the cache under $XDG_CACHE_HOME when it is set", async () => {
  const m = await machine();
  const xdg = { XDG_CACHE_HOME: join(m.root, "xdg-cache") };
  await checkOn(m, xdg);
  expect(await latestOn(m)).toMatchObject(UNKNOWN);
  expect(await latestOn(m, xdg)).toMatchObject({ latest: "1.1.0" });
});

test("--version ignores a relative XDG_CACHE_HOME and keeps the cache under $HOME/.cache", async () => {
  const m = await machine();
  await checkOn(m, { XDG_CACHE_HOME: "xdg-cache" });
  expect(existsSync(cachePath(m))).toBe(true);
  expect(await latestOn(m, { XDG_CACHE_HOME: "xdg-cache" })).toMatchObject({ latest: "1.1.0" });
});

test("--version reads a relative HOME from the call's working folder, so the cache stays under it", async () => {
  const m = await machine();
  const run = (env: Readonly<Record<string, string>>) =>
    cliOf(m).run(["--version"], {
      env: { HOME: basename(m.home), ...env },
      cwd: dirname(m.home),
      resources: [replace(npm, m.npm)],
    });
  await run(CHECK);
  expect(existsSync(cachePath(m))).toBe(true);
  expect((await run({})).data).toMatchObject({ latest: "1.1.0" });
});

test("--version compares the cached latest with the version running now", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.1.0" });
  await checkOn(m);
  await m.installTo(m.packageDir, { version: "1.1.0", skills: [] });
  expect(await latestOn(m)).toMatchObject({ version: "1.1.0", latest: "1.1.0", upToDate: true });
});

test("--version on a terminal adds a line naming update only when the running version is behind", async () => {
  const onTerminal = async (m: Machine) => {
    await checkOn(m);
    const cli = createCli({
      name: "tool",
      packageFrom: m.packageDir,
      commands: { self: { ...globalSetup() } },
    });
    return (await cli.run(["--version"], { env: m.env, isTTY: true })).stdout;
  };
  expect(await onTerminal(await machine({ installed: "1.0.0", latest: "1.1.0" }))).toBe(
    "1.0.0\nlatest 1.1.0 — run `tool self update`",
  );
  expect(await onTerminal(await machine({ installed: "1.1.0", latest: "1.1.0" }))).toBe("1.1.0");
});

const cached = async (m: Machine): Promise<unknown> => readJson(cachePath(m));

test("an Update Check records what it found while a --version holds the cache open", async () => {
  const m = await machine();
  await checkOn(m);
  m.release("1.2.0", []);
  const check = await heldWhile(cachePath(m), () => checkOn(m));
  expect(check.exitCode).toBe(0);
  expect(await cached(m)).toMatchObject({ latest: "1.2.0", error: null });
  expect(await readdir(dirname(cachePath(m)))).toEqual(["update-check.json"]);
});

test("an Update Check that cannot replace the cache leaves no temporary file beside it", async () => {
  const m = await machine();
  await mkdir(cachePath(m), { recursive: true });
  await expect(checkOn(m)).rejects.toThrow(/update-check\.json/);
  expect(await readdir(dirname(cachePath(m)))).toEqual(["update-check.json"]);
});

test("a failed Update Check keeps the latest it knew and records its error", async () => {
  let failing = false;
  const m = await machine({
    answer: (args) =>
      failing && args[0] === "view" ? npmFailure("npm error code ETIMEDOUT") : undefined,
  });
  await checkOn(m);
  failing = true;
  m.release("1.2.0", []);
  const failed = await checkOn(m);
  expect(failed.exitCode).toBe(0);
  expect(await latestOn(m)).toMatchObject({ latest: "1.1.0", upToDate: false });
  expect(await cached(m)).toMatchObject({
    latest: "1.1.0",
    error: expect.stringContaining("npm view exited with code 1"),
  });
});

test("an Update Check asks npm with the package's registry flags", async () => {
  const m = await machine();
  await checkOn(m);
  expect(m.calls).toContainEqual(["view", "-g", "@acme/tool@latest", "version", REGISTRY_FLAG]);
});

test("an Update Check records a running CLI that is not npm's global install", async () => {
  const m = await machine();
  const npx = await m.npxCache();
  await runOn(m, ["--version"], {}, npx, { ...m.env, ...CHECK });
  expect(await cached(m)).toMatchObject({ global: false, error: null });
  expect(m.calls.some((args) => args[0] === "view")).toBe(false);
});

test("an Update Check with no answer by its deadline gives up and records it", async () => {
  const m = await machine();
  const slowNpm: typeof m.npm = async (args) => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return m.npm(args);
  };
  const instant = { now: () => Date.now(), sleep: async () => undefined };
  const r = await cliOf(m).run(["--version"], {
    env: { ...m.env, ...CHECK },
    resources: [replace(npm, slowNpm)],
    clock: instant,
  });
  expect(r.exitCode).toBe(0);
  expect(await cached(m)).toMatchObject({ latest: null, error: "No answer within 30 s." });
});

test.each([[["update", "--dry-run"]], [["update"]]])(
  "%j records the latest it found for --version",
  async (argv) => {
    const m = await machine({ installed: "1.0.0", latest: "1.1.0" });
    expect((await runOn(m, argv)).exitCode).toBe(0);
    expect(await latestOn(m)).toMatchObject({ latest: "1.1.0" });
  },
);

test("an update that fails before it has planned records nothing", async () => {
  const m = await machine({
    answer: (args) => (args[0] === "view" ? npmFailure("npm error code ETIMEDOUT") : undefined),
  });
  expect((await runOn(m, ["update", "--dry-run"])).exitCode).not.toBe(0);
  expect(existsSync(cachePath(m))).toBe(false);
});

test("an update whose latest declares a Skill it cannot install records nothing", async () => {
  const m = await machine();
  m.release("1.2.0", ["../outside"]);
  expect((await runOn(m, ["update", "--dry-run"])).error?.code).toBe("SKILL_INVALID");
  expect(existsSync(cachePath(m))).toBe(false);
});

test("update records the latest under the XDG_CACHE_HOME it is given", async () => {
  const m = await machine();
  const xdg = { XDG_CACHE_HOME: join(m.root, "xdg-cache") };
  await runOn(m, ["update", "--dry-run"], {}, m.packageDir, { ...m.env, ...xdg });
  expect(await latestOn(m)).toMatchObject(UNKNOWN);
  expect(await latestOn(m, xdg)).toMatchObject({ latest: "1.1.0" });
});

test("--version of a CLI given a version gives both null and asks npm nothing", async () => {
  const m = await machine();
  const cli = createCli({ name: "tool", version: "1.0.0", commands: { ...globalSetup() } });
  const r = await cli.run(["--version"], {
    env: { ...m.env, ...CHECK },
    resources: [replace(npm, m.npm)],
  });
  expect(r.data).toMatchObject(UNKNOWN);
  expect(m.calls).toEqual([]);
});

test("a group's --version gives the latest as the CLI's does", async () => {
  const m = await machine();
  await checkOn(m);
  const cli = createCli({
    name: "tool",
    packageFrom: m.packageDir,
    commands: { self: { ...globalSetup() } },
  });
  const r = await cli.run(["self", "--version"], { env: m.env });
  expect(r.data).toMatchObject({ latest: "1.1.0", upToDate: false });
});

test("cli.run's --version answers from a stale cache and checks nothing", async () => {
  const m = await machine();
  await checkOn(m);
  const before = await cached(m);
  const calls = m.calls.length;
  const later = { now: () => Date.now() + 2 * 24 * 60 * 60 * 1000, sleep: async () => undefined };
  const r = await cliOf(m).run(["--version"], {
    env: m.env,
    resources: [replace(npm, m.npm)],
    clock: later,
  });
  expect(r.data).toMatchObject({ latest: "1.1.0" });
  expect(m.calls.length).toBe(calls);
  expect(await cached(m)).toEqual(before);
});
