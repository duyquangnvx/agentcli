import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { createCli, defineCommand, type RunResult, replace } from "../../src/index.ts";
import { globalSetup, type NpmRun, npm } from "../../src/setup/index.ts";
import { SCOPED, scratch, writePackage } from "./machine.ts";
import { type Registry, startRegistry, tarballOf } from "./registry.ts";

const REAL_NPM_TIMEOUT_MS = 60_000;

const NPM_CONFIG_VARIABLE = /^npm_config_/i;

let registry: Registry | undefined;

beforeEach(() => {
  for (const name of Object.keys(process.env).filter((key) => NPM_CONFIG_VARIABLE.test(key))) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await registry?.close();
  registry = undefined;
});

const scratchEnv = (root: string): Readonly<Record<string, string>> => ({
  HOME: join(root, "home"),
  XDG_CONFIG_HOME: join(root, "home", ".config"),
});

const realMachine = async (prefixName = "prefix", skills?: readonly string[]) => {
  registry = await startRegistry({
    name: SCOPED.name,
    latest: "1.1.0",
    tarball: await tarballOf(SCOPED.name, "1.1.0"),
    ...(skills && { agentcli: { skills } }),
  });
  const root = await scratch();
  const prefix = join(root, prefixName);
  const packageDir = join(root, "running");
  await writePackage(packageDir, { name: SCOPED.name, version: "1.0.0", registry: registry.url });
  vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
  const cli = createCli({ name: "tool", packageFrom: packageDir, commands: { ...globalSetup() } });
  const env = scratchEnv(root);
  const run = (argv: readonly string[]): Promise<RunResult> => cli.run(argv, { env });
  const dryRun = (): Promise<RunResult> => run(["setup", "--dry-run"]);
  const globalDir =
    process.platform === "win32"
      ? join(prefix, "node_modules", SCOPED.name)
      : join(prefix, "lib", "node_modules", SCOPED.name);
  const installed = join(globalDir, "package.json");
  return { root, prefix, env, run, dryRun, globalDir, installed, registry: registry.url };
};

const userNpmrc = async (root: string, lines: readonly string[]): Promise<void> => {
  const file = join(root, "npmrc");
  await writeFile(file, `${lines.join("\n")}\n`);
  vi.stubEnv("npm_config_userconfig", file);
};

const runIn = async <T>(dir: string, step: () => Promise<T>): Promise<T> => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await step();
  } finally {
    process.chdir(before);
  }
};

test(
  "setup finds a global prefix whose path holds a UUID, which npm redacts in what it prints",
  async () => {
    const m = await realMachine("prefix-123e4567-e89b-12d3-a456-426614174000");
    vi.stubEnv("npm_config_prefix", m.prefix);
    const r = await m.dryRun();
    expect(r.error).toBeUndefined();
    expect(r.data).toEqual({
      package: SCOPED.name,
      from: "1.0.0",
      latest: "1.1.0",
      prefix: m.prefix,
      registry: m.registry,
      skills: {
        add: [],
        adopt: [],
        replace: [],
        remove: [],
        kept: [],
        overwritten: [],
        leftovers: { restore: [], delete: [] },
        deferred: false,
      },
    });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "update finds a global install whose prefix holds a UUID, which npm redacts in what it prints",
  async () => {
    const m = await realMachine("prefix-123e4567-e89b-12d3-a456-426614174000");
    vi.stubEnv("npm_config_prefix", m.prefix);
    await writePackage(m.globalDir, { name: SCOPED.name, version: "1.0.0", registry: m.registry });
    const cli = createCli({
      name: "tool",
      packageFrom: m.globalDir,
      commands: { ...globalSetup() },
    });
    const r = await cli.run(["update", "--dry-run"], { env: m.env });
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix, latest: "1.1.0", upToDate: false });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "update from a dev build fails as NOT_GLOBAL_INSTALL and installs nothing",
  async () => {
    const m = await realMachine();
    vi.stubEnv("npm_config_prefix", m.prefix);
    const r = await m.run(["update"]);
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("NOT_GLOBAL_INSTALL");
    expect(existsSync(m.installed)).toBe(false);
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup finds the global prefix from inside a project whose .npmrc sets another prefix",
  async () => {
    const m = await realMachine();
    await userNpmrc(m.root, [`prefix=${m.prefix}`]);
    const project = join(m.root, "project");
    await mkdir(project);
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "project" }));
    await writeFile(join(project, ".npmrc"), `prefix=${join(project, "elsewhere")}\n`);

    const r = await runIn(project, m.dryRun);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup finds the global prefix from inside a project with workspaces turned on",
  async () => {
    const m = await realMachine();
    vi.stubEnv("npm_config_prefix", m.prefix);
    const project = join(m.root, "project");
    await mkdir(project);
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ name: "project", workspaces: ["a", "b"] }),
    );
    for (const name of ["a", "b"]) {
      await mkdir(join(project, name));
      await writeFile(join(project, name, "package.json"), JSON.stringify({ name }));
    }
    await writeFile(join(project, ".npmrc"), "workspaces=true\n");

    const r = await runIn(project, m.dryRun);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup installs even when npm's environment turns on its own dry run",
  async () => {
    const m = await realMachine();
    vi.stubEnv("npm_config_prefix", m.prefix);
    vi.stubEnv("npm_config_dry_run", "true");
    const r = await m.run(["setup"]);
    expect(r.error).toBeUndefined();
    expect(existsSync(m.installed)).toBe(true);
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup reads the latest version when npm's environment asks for JSON output",
  async () => {
    const m = await realMachine();
    vi.stubEnv("npm_config_prefix", m.prefix);
    vi.stubEnv("npm_config_json", "true");
    const r = await m.dryRun();
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ latest: "1.1.0", prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test.each([
  ["by default", undefined],
  ["when npm's environment asks for JSON output", "true"],
])(
  "setup --dry-run from an older version reads the latest's Skills from the registry %s",
  async (_, json) => {
    const m = await realMachine("prefix", ["skills/tracker", "skills/tracker-admin"]);
    vi.stubEnv("npm_config_prefix", m.prefix);
    if (json) vi.stubEnv("npm_config_json", json);
    const r = await m.dryRun();
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({
      skills: { add: [{ name: "tracker" }, { name: "tracker-admin" }] },
    });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "a missing package is PACKAGE_NOT_FOUND even when npm's environment silences its log",
  async () => {
    registry = await startRegistry({ name: SCOPED.name, latest: "1.1.0" });
    const root = await scratch();
    const packageDir = join(root, "running");
    await writePackage(packageDir, {
      name: "@acme/gone",
      version: "1.0.0",
      registry: registry.url,
    });
    vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
    vi.stubEnv("npm_config_loglevel", "silent");
    const cli = createCli({
      name: "tool",
      packageFrom: packageDir,
      commands: { ...globalSetup() },
    });
    const r = await cli.run(["setup", "--dry-run"], { env: scratchEnv(root) });
    expect(r.error).toMatchObject({
      code: "PACKAGE_NOT_FOUND",
      details: { package: "@acme/gone", registry: registry.url },
    });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup prints a global prefix holding a backslash verbatim",
  async () => {
    const m = await realMachine("prefix\\new");
    vi.stubEnv("npm_config_prefix", m.prefix);
    const r = await m.dryRun();
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup runs the npm beside Node, not the first npm on PATH",
  async () => {
    const m = await realMachine();
    vi.stubEnv("npm_config_prefix", m.prefix);
    const bin = join(m.root, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "npm"), "#!/bin/sh\necho 'the npm on PATH ran' >&2\nexit 99\n", {
      mode: 0o755,
    });
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
    const r = await m.run(["setup"]);
    expect(r.error).toBeUndefined();
    expect(existsSync(m.installed)).toBe(true);
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup finds the global prefix when npm's script-shell is one whose echo prints nothing",
  async () => {
    const m = await realMachine();
    vi.stubEnv("npm_config_prefix", m.prefix);
    const silentShell = join(m.root, "silent-shell");
    await writeFile(silentShell, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    vi.stubEnv("npm_config_script_shell", silentShell);
    const r = await m.dryRun();
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "setup asks the registry a global install uses, not the one a project's .npmrc names",
  async () => {
    const project = await startRegistry({ name: "tool", latest: "2.0.0" });
    try {
      registry = await startRegistry({ name: "tool", latest: "1.1.0" });
      const root = await scratch();
      const packageDir = join(root, "running");
      await writePackage(packageDir, { name: "tool", version: "1.0.0" });
      vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
      vi.stubEnv("npm_config_prefix", join(root, "prefix"));
      await userNpmrc(root, [`registry=${registry.url}`]);
      const projectDir = join(root, "project");
      await mkdir(projectDir);
      await writeFile(join(projectDir, "package.json"), JSON.stringify({ name: "project" }));
      await writeFile(join(projectDir, ".npmrc"), `registry=${project.url}\n`);
      const cli = createCli({
        name: "tool",
        packageFrom: packageDir,
        commands: { ...globalSetup() },
      });

      const r = await runIn(projectDir, () =>
        cli.run(["setup", "--dry-run"], { env: scratchEnv(root) }),
      );
      expect(r.error).toBeUndefined();
      expect(r.data).toMatchObject({ latest: "1.1.0", registry: null });
    } finally {
      await project.close();
    }
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "the npm Resource passes what follows -- to the command npm runs untouched",
  async () => {
    const root = await scratch();
    vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
    const printArgs = "console.log(JSON.stringify(process.argv.slice(1)))";
    const args = defineCommand({
      description: "Print the arguments a command run by npm exec gets.",
      input: z.object({}),
      uses: { npm },
      run: async (_input, ctx) => {
        const outcome = await ctx.npm(["exec", "--", process.execPath, "-e", printArgs, "only"]);
        return JSON.parse(outcome.stdout);
      },
    });
    const cli = createCli({ name: "tool", version: "1.0.0", commands: { args } });
    const r = await runIn(root, () => cli.run(["args"]));
    expect(r.error).toBeUndefined();
    expect(r.data).toEqual(["only"]);
  },
  REAL_NPM_TIMEOUT_MS,
);

const fixture = fileURLToPath(new URL("./fixtures/setup-cli.ts", import.meta.url));
const UPDATE_CHECK_OFF = /^(?:CI|NO_UPDATE_NOTIFIER|npm_config_.*)$/i;
const CACHE_POLL_MS = 100;

const versionOf = (env: Readonly<Record<string, string>>) =>
  new Promise<{ readonly exitCode: number | null; readonly stdout: string }>((resolve) => {
    const child = spawn(process.execPath, ["--conditions=source", fixture, "--version"], {
      stdio: ["ignore", "pipe", "ignore"],
      env,
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("close", (exitCode) => resolve({ exitCode, stdout }));
  });

const mainEnv = (m: Awaited<ReturnType<typeof realMachine>>): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) =>
      value === undefined || UPDATE_CHECK_OFF.test(key) ? [] : [[key, value]],
    ),
  ),
  ...m.env,
  FIXTURE_PACKAGE_DIR: m.globalDir,
  npm_config_cache: join(m.root, "npm-cache"),
  npm_config_prefix: m.prefix,
});

const cacheOf = (m: Awaited<ReturnType<typeof realMachine>>): string =>
  join(m.env.HOME ?? "", ".cache", "tool", "update-check.json");

const untilCached = async (path: string, latest: string): Promise<void> => {
  const deadline = Date.now() + REAL_NPM_TIMEOUT_MS / 2;
  while (Date.now() < deadline) {
    if (existsSync(path) && (await readFile(path, "utf8")).includes(`"${latest}"`)) return;
    await new Promise((resolve) => setTimeout(resolve, CACHE_POLL_MS));
  }
};

test(
  "cli.main's --version answers at once with no cache, and the Update Check it starts lets a later one name the latest",
  async () => {
    const m = await realMachine();
    await writePackage(m.globalDir, { name: SCOPED.name, version: "1.0.0", registry: m.registry });
    const env = mainEnv(m);

    const first = await versionOf(env);
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ latest: null, upToDate: null });
    expect(existsSync(cacheOf(m))).toBe(false);

    await untilCached(cacheOf(m), "1.1.0");
    const later = await versionOf(env);
    expect(JSON.parse(later.stdout)).toMatchObject({ latest: "1.1.0", upToDate: false });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "cli.main's --version answers from a stale cache at once, and the Update Check it starts replaces it",
  async () => {
    const m = await realMachine();
    await writePackage(m.globalDir, { name: SCOPED.name, version: "1.0.0", registry: m.registry });
    const older: NpmRun = async (args) => ({
      code: 0,
      stdout: args[0] === "exec" ? `${m.prefix}\n` : "1.0.5\n",
      stderr: "",
    });
    const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
    await createCli({ name: "tool", packageFrom: m.globalDir, commands: { ...globalSetup() } }).run(
      ["--version"],
      {
        env: { ...m.env, AGENTCLI_UPDATE_CHECK: "1" },
        resources: [replace(npm, older)],
        clock: {
          now: () => twoDaysAgo,
          sleep: (_ms, signal) =>
            new Promise((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            ),
        },
      },
    );
    const env = mainEnv(m);

    const stale = await versionOf(env);
    expect(JSON.parse(stale.stdout)).toMatchObject({ latest: "1.0.5", upToDate: false });

    await untilCached(cacheOf(m), "1.1.0");
    const later = await versionOf(env);
    expect(JSON.parse(later.stdout)).toMatchObject({ latest: "1.1.0", upToDate: false });
  },
  REAL_NPM_TIMEOUT_MS,
);
