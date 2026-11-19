import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Cli, createCli, type RunResult, replace } from "@duyquangnvx/agentcli";
import {
  type GlobalSetupOptions,
  globalSetup,
  type NpmOutcome,
  type NpmRun,
  npm,
} from "../src/index.ts";

export interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly registry?: string;
}

export const scratch = (): Promise<string> => mkdtemp(join(tmpdir(), "agentcli-setup-"));

export const writePackage = async (
  dir: string,
  { name, version, registry }: Manifest,
): Promise<void> => {
  await mkdir(dir, { recursive: true });
  const publishConfig = registry ? { publishConfig: { registry } } : {};
  await writeFile(join(dir, "package.json"), JSON.stringify({ name, version, ...publishConfig }));
};

export const SCOPED = { name: "@acme/tool", registry: "https://npm.acme.dev/" } as const;
export const REGISTRY_FLAG = "--@acme:registry=https://npm.acme.dev/";

export type Answer = (args: readonly string[]) => NpmOutcome | undefined;

export interface Machine {
  readonly root: string;
  readonly prefix: string;
  readonly home: string;
  readonly packageDir: string;
  readonly calls: readonly (readonly string[])[];
  readonly npm: NpmRun;
  readonly env: Readonly<Record<string, string>>;
}

export interface MachineOptions {
  readonly installed?: string;
  readonly latest?: string;
  readonly manifest?: Partial<Manifest>;
  readonly answer?: Answer;
}

const ok = (stdout: string): NpmOutcome => ({ code: 0, stdout, stderr: "" });

export const machine = async ({
  installed = "1.0.0",
  latest = "1.1.0",
  manifest = {},
  answer = () => undefined,
}: MachineOptions = {}): Promise<Machine> => {
  const root = await scratch();
  const prefix = join(root, "prefix");
  const home = join(root, "home");
  const name = manifest.name ?? SCOPED.name;
  const packageDir =
    process.platform === "win32"
      ? join(prefix, "node_modules", name)
      : join(prefix, "lib", "node_modules", name);
  await mkdir(home);
  await writePackage(packageDir, { ...SCOPED, version: installed, ...manifest });
  const calls: (readonly string[])[] = [];
  const npm: NpmRun = async (args) => {
    calls.push([...args]);
    const answered = answer(args);
    if (answered) return answered;
    if (args[0] === "exec") return ok(`${prefix}\n`);
    if (args[0] === "view") return ok(`${latest}\n`);
    return ok("");
  };
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
  return { root, prefix, home, packageDir, calls, npm, env };
};

export const cliOf = (
  m: Machine,
  options: GlobalSetupOptions = {},
  packageDir: string = m.packageDir,
): Cli => createCli({ name: "tool", packageDir, commands: { ...globalSetup(options) } });

export const runOn = (
  m: Machine,
  argv: readonly string[],
  options: GlobalSetupOptions = {},
  packageDir: string = m.packageDir,
): Promise<RunResult> =>
  cliOf(m, options, packageDir).run(argv, { env: m.env, resources: [replace(npm, m.npm)] });

export const npmFailure = (stderr: string): NpmOutcome => ({ code: 1, stdout: "", stderr });

export const isInstall = (args: readonly string[]): boolean => args[0] === "install";
