import { lstat, mkdir, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect } from "vitest";

import { tempDir } from "../../../../scripts/temp-dir.ts";
import { type Cli, createCli, type RunResult, replace } from "../../src/index.ts";
import {
  type GlobalSetupOptions,
  globalSetup,
  type NpmOutcome,
  type NpmRun,
  npm,
} from "../../src/setup/index.ts";

export interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly registry?: string | undefined;
  readonly skills?: readonly string[] | undefined;
  readonly docs?: string | undefined;
}

export const scratch = (): Promise<string> => tempDir("agentcli-setup-");

export const writePackage = async (
  dir: string,
  { name, version, registry, skills, docs }: Manifest,
): Promise<void> => {
  await mkdir(dir, { recursive: true });
  const publishConfig = registry ? { publishConfig: { registry } } : {};
  const files = docs === undefined ? ["skills"] : ["skills", docs];
  const declared = skills ? { files, agentcli: { skills, docs } } : {};
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name, version, ...declared, ...publishConfig }),
  );
};

export const SETUP_FILE_WORK_TEST_MS = 20_000;

export const SCOPED = { name: "@acme/tool", registry: "https://npm.acme.dev/" } as const;
export const REGISTRY_FLAG = "--@acme:registry=https://npm.acme.dev/";
export const SKILL = "skills/tool";

type Answer = (args: readonly string[]) => NpmOutcome | undefined;

interface Release {
  readonly version: string;
  readonly skills: readonly string[];
}

/** What a package holds at each declared Skill path: the Skill, nothing, or a file instead of its folder. */
type Shipping = "skills" | "nothing" | "a file";

export interface Machine {
  readonly root: string;
  readonly prefix: string;
  readonly home: string;
  readonly packageDir: string;
  readonly calls: readonly (readonly string[])[];
  readonly npm: NpmRun;
  readonly env: Readonly<Record<string, string>>;
  readonly recordPath: string;
  /** Makes `version`, declaring `skills`, the registry's latest, and what its package holds at them. */
  release(version: string, skills: readonly string[], ships?: Shipping): void;
  /** Writes a package of this name, declaring and shipping `skills`, into `dir`, as npm would. */
  installTo(dir: string, release: Release, ships?: Shipping): Promise<void>;
  /** A running package outside the global install, as `npx` runs it. */
  npxCache(release?: Partial<Release>): Promise<string>;
  copyOf(name: string): string;
  linkOf(name: string): string;
}

export interface MachineOptions {
  readonly installed?: string;
  readonly latest?: string;
  readonly manifest?: Partial<Manifest>;
  readonly answer?: Answer;
  /** The Skills the installed package and the registry's latest declare. */
  readonly skills?: readonly string[];
  /** What the package npm installs holds at the Skill paths it declares. */
  readonly ships?: Shipping;
  readonly docs?: boolean;
  readonly afterInstall?: (dir: string, version: string) => Promise<void>;
}

export const DOCS = "docs";

const ok = (stdout: string): NpmOutcome => ({ code: 0, stdout, stderr: "" });

export const machine = async ({
  installed = "1.0.0",
  latest = "1.1.0",
  manifest = {},
  answer = () => undefined,
  skills = [SKILL],
  ships = "skills",
  docs = false,
  afterInstall = async () => {},
}: MachineOptions = {}): Promise<Machine> => {
  const root = await scratch();
  const prefix = join(root, "prefix");
  const home = join(root, "home");
  const name = manifest.name ?? SCOPED.name;
  const packageDir =
    process.platform === "win32"
      ? join(prefix, "node_modules", name)
      : join(prefix, "lib", "node_modules", name);
  const installTo = async (
    dir: string,
    release: Release,
    shipping: Shipping = "skills",
  ): Promise<void> => {
    await rm(dir, { recursive: true, force: true });
    await writePackage(dir, {
      ...SCOPED,
      ...manifest,
      ...release,
      docs: docs ? DOCS : undefined,
    });
    if (docs) {
      await mkdir(join(dir, DOCS), { recursive: true });
      await writeFile(join(dir, DOCS, "README.md"), `# Tool\n\ndocs of ${release.version}`);
    }
    for (const skill of release.skills) {
      if (shipping === "nothing") continue;
      if (shipping === "a file") {
        await mkdir(join(dir, skill, ".."), { recursive: true });
        await writeFile(join(dir, skill), `not a Skill folder`);
        continue;
      }
      await mkdir(join(dir, skill), { recursive: true });
      await writeFile(join(dir, skill, "SKILL.md"), `skill of ${release.version}`);
    }
  };
  await mkdir(home);
  await installTo(packageDir, { version: installed, skills });
  const registry: { latest: string; skills: readonly string[]; ships: Shipping } = {
    latest,
    skills,
    ships,
  };
  const calls: (readonly string[])[] = [];
  const npm: NpmRun = async (args) => {
    calls.push([...args]);
    const answered = answer(args);
    if (answered) return answered;
    if (args[0] === "exec") return ok(`${prefix}\n`);
    if (args[0] === "view" && args.includes("agentcli")) {
      return ok(`${JSON.stringify({ skills: registry.skills })}\n`);
    }
    if (args[0] === "view") return ok(`${registry.latest}\n`);
    await installTo(
      packageDir,
      { version: registry.latest, skills: registry.skills },
      registry.ships,
    );
    await afterInstall(packageDir, registry.latest);
    return ok("");
  };
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
  return {
    root,
    prefix,
    home,
    packageDir,
    calls,
    npm,
    env,
    recordPath: join(home, ".config", "tool", "skills.json"),
    release: (version, declared, shipping = "skills") => {
      registry.latest = version;
      registry.skills = declared;
      registry.ships = shipping;
    },
    installTo,
    npxCache: async ({ version = registry.latest, skills: declared = registry.skills } = {}) => {
      const dir = join(await scratch(), "_npx", "node_modules", name);
      await installTo(dir, { version, skills: declared });
      for (const skill of declared) {
        await writeFile(join(dir, skill, "SKILL.md"), "skill of the npx cache");
      }
      return dir;
    },
    copyOf: (skill) => join(home, ".agents", "skills", skill),
    linkOf: (skill) => join(home, ".claude", "skills", skill),
  };
};

export const cliOf = (
  m: Machine,
  options: GlobalSetupOptions = {},
  packageDir: string = m.packageDir,
): Cli =>
  createCli({ name: "tool", packageFrom: packageDir, commands: { ...globalSetup(options) } });

export const runOn = (
  m: Machine,
  argv: readonly string[],
  options: GlobalSetupOptions = {},
  packageDir: string = m.packageDir,
  env: Readonly<Record<string, string>> = m.env,
): Promise<RunResult> =>
  cliOf(m, options, packageDir).run(argv, { env, resources: [replace(npm, m.npm)] });

export const npmFailure = (stderr: string): NpmOutcome => ({ code: 1, stdout: "", stderr });

export const isInstall = (args: readonly string[]): boolean => args[0] === "install";

export const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8"));

export const HASH: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

export const skillText = (dir: string): Promise<string> => readFile(join(dir, "SKILL.md"), "utf8");

export const isGone = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
    throw error;
  }
};

export const theirFolder = async (path: string, text: string): Promise<void> => {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "SKILL.md"), text);
};

/** A machine where `setup` already ran at `version`, declaring `skills`. */
export const setUpAt = async (
  version: string,
  skills: readonly string[],
  env: Readonly<Record<string, string>> = {},
  options: MachineOptions = {},
): Promise<Machine> => {
  const m = await machine({ installed: version, latest: version, skills, ...options });
  const r = await runOn(m, ["setup"], {}, m.packageDir, { ...m.env, ...env });
  expect(r.error).toBeUndefined();
  return m;
};

export const skillFile = (name: string, body: string): string =>
  `---\nname: ${name}\ndescription: Use the tool.\n---\n\n${body}\n`;

export const OLD = skillFile("tool", "the earlier install's tool");

export const earlierInstall = async (m: Machine, text: string | Buffer = OLD): Promise<void> => {
  await mkdir(m.copyOf("tool"), { recursive: true });
  await writeFile(join(m.copyOf("tool"), "SKILL.md"), text);
  await mkdir(dirname(m.linkOf("tool")), { recursive: true });
  await symlink("../../.agents/skills/tool", m.linkOf("tool"), "dir");
};

const HOLD_MS = 200;

export const heldWhile = async <T>(path: string, run: () => Promise<T>): Promise<T> => {
  const reader = await open(path, "r");
  const released = delay(HOLD_MS).then(() => reader.close());
  try {
    return await run();
  } finally {
    await released;
  }
};

export const backupRootOf = (m: Machine): string => join(m.home, ".config/tool/skills-backup");
