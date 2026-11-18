import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { CliError } from "../index.ts";
import { packageNotFound, writeDenied } from "./errors.ts";
import type { Package } from "./package.ts";

export interface NpmResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs npm with these arguments and resolves with how it exited; it does not reject on a non-zero exit. */
export type NpmRunner = (args: readonly string[]) => Promise<NpmResult>;

const NPM_NOT_FOUND = 127;

// npm's own launcher scripts differ per platform; its CLI module sits beside the Node that ships it.
const npmCliBesideNode = (): string => {
  const bin = dirname(process.execPath);
  return process.platform === "win32"
    ? join(bin, "node_modules", "npm", "bin", "npm-cli.js")
    : realpathSync(join(bin, "npm"));
};

export const npmBesideNode: NpmRunner = (args) => {
  let cli: string;
  try {
    cli = npmCliBesideNode();
  } catch (error) {
    return Promise.resolve({
      exitCode: NPM_NOT_FOUND,
      stdout: "",
      stderr: `No npm beside ${process.execPath}: ${(error as Error).message}`,
    });
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ exitCode: NPM_NOT_FOUND, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
};

const STDERR_TAIL_LINES = 20;
const DENIED = /\bE(?:ACCES|PERM)\b/;
const NPM_PATH_LINE = /^npm (?:error|ERR!) path (.+)$/m;
const NOT_FOUND = /^npm (?:error|ERR!) code E404$/m;

const npmFailed = (argv: readonly string[], { exitCode, stderr }: NpmResult): CliError => {
  if (DENIED.test(stderr)) {
    return writeDenied(NPM_PATH_LINE.exec(stderr)?.[1] ?? "the npm global prefix");
  }
  const tail = stderr.trimEnd().split("\n").slice(-STDERR_TAIL_LINES);
  return new CliError("NPM_FAILED", `npm ${argv[0]} exited with code ${exitCode}.`, {
    hint: "Read npm's own words in details.stderr.",
    details: { argv: ["npm", ...argv], stderr: tail },
  });
};

// npm redacts UUID-like strings in all it prints, `npm prefix -g` included, but not what a child of `npm exec`
// prints. Global mode skips a project's .npmrc and workspaces, and the pinned shell matches the echo's syntax.
const PRINT_GLOBAL_PREFIX =
  process.platform === "win32"
    ? ["exec", "-g", "--script-shell=cmd.exe", "-c", "echo %npm_config_global_prefix%"]
    : ["exec", "-g", "--script-shell=/bin/sh", "-c", 'echo "$npm_config_global_prefix"'];

const SkillList = z.array(z.string().min(1));

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export interface PackageNpm {
  latestVersion(): Promise<string>;
  /** The Skill folders `version` declares in its `agentcli.skills`, read from the registry. */
  skillsOf(version: string): Promise<string[]>;
  globalPrefix(): Promise<string>;
  install(version: string): Promise<void>;
}

/** The npm calls setup and update make for one package, with its registry flags; they throw NPM_FAILED or WRITE_DENIED, and latestVersion PACKAGE_NOT_FOUND. */
export const packageNpm = (npm: NpmRunner, pkg: Package): PackageNpm => {
  const call = async (args: readonly string[]): Promise<NpmResult & { argv: string[] }> => {
    const argv = [...args, ...pkg.registryFlags];
    return { ...(await npm(argv)), argv };
  };
  const stdoutOf = async (args: readonly string[]): Promise<string> => {
    const result = await call(args);
    if (result.exitCode !== 0) throw npmFailed(result.argv, result);
    return result.stdout.trim();
  };

  return {
    latestVersion: async () => {
      const result = await call(["view", `${pkg.name}@latest`, "version"]);
      if (result.exitCode === 0) return result.stdout.trim();
      if (NOT_FOUND.test(result.stderr)) throw packageNotFound(pkg.name, pkg.registry);
      throw npmFailed(result.argv, result);
    },
    skillsOf: async (version) => {
      const args = ["view", `${pkg.name}@${version}`, "agentcli.skills", "--json"];
      const stdout = await stdoutOf(args);
      if (stdout === "") return [];
      const parsed = SkillList.safeParse(parseJson(stdout));
      if (parsed.success) return parsed.data;
      throw new CliError("NPM_FAILED", "npm did not print a list of Skill folders.", {
        hint: "Read what npm printed in details.stdout.",
        details: { argv: ["npm", ...args, ...pkg.registryFlags], stdout },
      });
    },
    globalPrefix: async () => {
      const stdout = await stdoutOf(PRINT_GLOBAL_PREFIX);
      if (stdout.includes("\n") || !isAbsolute(stdout)) {
        throw new CliError(
          "NPM_FAILED",
          "npm did not print one absolute path as its global prefix.",
          {
            hint: "Read what npm printed in details.stdout.",
            details: { argv: ["npm", ...PRINT_GLOBAL_PREFIX], stdout },
          },
        );
      }
      return stdout;
    },
    install: async (version) => {
      await stdoutOf(["install", "-g", `${pkg.name}@${version}`]);
    },
  };
};

/** Where `npm install -g` puts a package under this prefix. */
export const globalDirOf = (prefix: string, name: string): string =>
  process.platform === "win32"
    ? join(prefix, "node_modules", name)
    : join(prefix, "lib", "node_modules", name);
