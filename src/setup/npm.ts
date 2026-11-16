import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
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

/** Calls npm with the package's registry flags; resolves with its trimmed stdout, or throws NPM_FAILED, PACKAGE_NOT_FOUND or WRITE_DENIED. */
export const npmCaller =
  (npm: NpmRunner, pkg: Package) =>
  async (args: readonly string[]): Promise<string> => {
    const argv = [...args, ...pkg.registryFlags];
    const { exitCode, stdout, stderr } = await npm(argv);
    if (exitCode === 0) return stdout.trim();
    if (DENIED.test(stderr)) {
      throw writeDenied(NPM_PATH_LINE.exec(stderr)?.[1] ?? "the npm global prefix");
    }
    if (NOT_FOUND.test(stderr)) throw packageNotFound(pkg.name, pkg.registry);
    const tail = stderr.trimEnd().split("\n").slice(-STDERR_TAIL_LINES);
    throw new CliError("NPM_FAILED", `npm ${args[0]} exited with code ${exitCode}.`, {
      hint: "Read npm's own words in details.stderr.",
      details: { argv: ["npm", ...argv], stderr: tail },
    });
  };

// npm redacts UUID-like strings in all it prints, `npm prefix -g` included, but not what a child of `npm exec`
// prints. Global mode skips a project's .npmrc and workspaces, and the pinned shell matches the echo's syntax.
const PRINT_GLOBAL_PREFIX_ARGS =
  process.platform === "win32"
    ? ["exec", "-g", "--script-shell=cmd.exe", "-c", "echo %npm_config_global_prefix%"]
    : ["exec", "-g", "--script-shell=/bin/sh", "-c", 'echo "$npm_config_global_prefix"'];

/** The npm global prefix as npm resolves it, read past npm's redaction of what it prints. */
export const globalPrefix = async (
  runNpm: (args: readonly string[]) => Promise<string>,
): Promise<string> => {
  const stdout = await runNpm(PRINT_GLOBAL_PREFIX_ARGS);
  if (stdout.includes("\n") || !isAbsolute(stdout)) {
    throw new CliError("NPM_FAILED", "npm did not print one absolute path as its global prefix.", {
      hint: "Read what npm printed in details.stdout.",
      details: { argv: ["npm", ...PRINT_GLOBAL_PREFIX_ARGS], stdout },
    });
  }
  return stdout;
};

/** Where `npm install -g` puts a package under this prefix. */
export const globalDirOf = (prefix: string, name: string): string =>
  process.platform === "win32"
    ? join(prefix, "node_modules", name)
    : join(prefix, "lib", "node_modules", name);
