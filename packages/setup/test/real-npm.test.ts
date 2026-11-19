import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCli, type RunResult } from "@duyquangnvx/agentcli";
import { afterEach, expect, test, vi } from "vitest";
import { globalSetup } from "../src/index.ts";
import { SCOPED, scratch, writePackage } from "./machine.ts";
import { type Registry, startRegistry } from "./registry.ts";

const REAL_NPM_TIMEOUT_MS = 30_000;

let registry: Registry | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await registry?.close();
  registry = undefined;
});

const realMachine = async (prefixName = "prefix") => {
  registry = await startRegistry({ name: SCOPED.name, latest: "1.1.0" });
  const root = await scratch();
  const prefix = join(root, prefixName);
  const packageDir = join(root, "running");
  await writePackage(packageDir, { name: SCOPED.name, version: "1.0.0", registry: registry.url });
  vi.stubEnv("npm_config_cache", join(root, "npm-cache"));
  const cli = createCli({ name: "tool", packageDir, commands: { ...globalSetup() } });
  const dryRun = (): Promise<RunResult> => cli.run(["setup", "--dry-run"]);
  return { root, prefix, dryRun };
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
    });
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
