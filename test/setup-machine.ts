import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCli } from "../src/index.ts";
import { globalSetup, type NpmResult, type NpmRunner } from "../src/setup/index.ts";

interface Manifest {
  name: string;
  version: string;
  registry?: string;
  skills?: readonly string[];
  docs?: string;
}

export const scratch = (): Promise<string> => mkdtemp(join(tmpdir(), "agentcli-setup-"));

export const writePackage = async (
  dir: string,
  { name, version, registry, skills = [], docs }: Manifest,
): Promise<void> => {
  await mkdir(dir, { recursive: true });
  const publishConfig = registry ? { publishConfig: { registry } } : {};
  const files = docs ? ["skills", docs] : ["skills"];
  const agentcli = docs ? { skills, docs } : { skills };
  const manifest = { name, version, files, agentcli, ...publishConfig };
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
};

export const SCOPED = { name: "@acme/tool", registry: "https://npm.acme.dev/" };
export const REGISTRY_FLAG = "--@acme:registry=https://npm.acme.dev/";
export const SKILL = "skills/tool";

export interface Machine {
  prefix: string;
  home: string;
  /** Where npm installs the package globally. */
  globalDir: string;
  calls: string[][];
  npm: NpmRunner;
  /** Makes `version`, declaring `skills`, the registry's latest. */
  release(version: string, skills: readonly string[]): void;
}

export const installTo = async (
  dir: string,
  version: string,
  { skills = [SKILL], ships = true }: { skills?: readonly string[]; ships?: boolean } = {},
): Promise<void> => {
  await rm(dir, { recursive: true, force: true });
  await writePackage(dir, { ...SCOPED, version, skills, docs: "docs" });
  await mkdir(join(dir, "docs"));
  await writeFile(join(dir, "docs", "deploy.md"), `# Deploy\n\ndeploy of ${version}`);
  if (!ships) return;
  for (const skill of skills) {
    await mkdir(join(dir, skill), { recursive: true });
    await writeFile(join(dir, skill, "SKILL.md"), `skill of ${version}`);
  }
};

const globalNodeModules = (prefix: string): string =>
  process.platform === "win32" ? join(prefix, "node_modules") : join(prefix, "lib", "node_modules");

export const machine = async ({
  installed = "1.0.0",
  latest = "1.1.0",
  install = (): NpmResult | undefined => undefined,
  view = (): NpmResult | undefined => undefined,
  shipsSkill = true,
  skills = [SKILL] as readonly string[],
  prefixName = "prefix",
} = {}): Promise<Machine> => {
  const root = await scratch();
  const prefix = join(root, prefixName);
  const home = join(root, "home");
  const globalDir = join(globalNodeModules(prefix), SCOPED.name);
  await installTo(globalDir, installed);
  await mkdir(home);
  const calls: string[][] = [];
  const registry = { latest, skills };
  const ok = (stdout: string): NpmResult => ({ exitCode: 0, stdout, stderr: "" });
  const npm: NpmRunner = async (args) => {
    calls.push([...args]);
    if (args[0] === "exec") return ok(`${prefix}\n`);
    if (args[0] === "view") {
      const failure = view();
      if (failure) return failure;
      if (args[2] === "agentcli.skills") return ok(`${JSON.stringify(registry.skills)}\n`);
      return ok(`${registry.latest}\n`);
    }
    const failure = install();
    if (failure) return failure;
    await installTo(globalDir, registry.latest, { skills: registry.skills, ships: shipsSkill });
    return ok("");
  };
  const release = (version: string, declared: readonly string[]): void => {
    registry.latest = version;
    registry.skills = declared;
  };
  return { prefix, home, globalDir, calls, npm, release };
};

export const cliAt = (m: Machine, packageDir: string) =>
  createCli({
    name: "tool",
    packageDir,
    commands: { ...globalSetup({ npm: m.npm, home: m.home }) },
  });

export const NO_SYNC = { add: [], replace: [], remove: [] };

export const updateCli = (m: Machine, packageDir = m.globalDir) => cliAt(m, packageDir);

export const recordEarlier = async (m: Machine, name = "tool"): Promise<void> => {
  const dir = join(m.home, ".config/tool");
  await mkdir(dir, { recursive: true });
  const record = {
    version: "0.9.0",
    packageDir: m.globalDir,
    skills: {
      [name]: {
        copy: join(m.home, ".agents/skills", name),
        links: [join(m.home, ".claude/skills", name)],
        hash: "0".repeat(64),
      },
    },
  };
  await writeFile(join(dir, "skills.json"), JSON.stringify(record));
};

export const setupCli = cliAt;

export const npxCache = async (
  version = "1.1.0",
  skills: readonly string[] = [SKILL],
): Promise<string> => {
  const dir = join(await scratch(), "_npx", "node_modules", SCOPED.name);
  await installTo(dir, version, { skills });
  for (const skill of skills) {
    await writeFile(join(dir, skill, "SKILL.md"), "skill of the npx cache");
  }
  return dir;
};

export const readRecord = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8"));
