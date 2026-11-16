import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../index.ts";
import { writeDenied } from "./errors.ts";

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

/** Calls npm with the package's registry flags; resolves with its trimmed stdout, or throws NPM_FAILED or WRITE_DENIED. */
export const npmCaller =
  (npm: NpmRunner, registryFlags: readonly string[]) =>
  async (args: readonly string[]): Promise<string> => {
    const argv = [...args, ...registryFlags];
    const { exitCode, stdout, stderr } = await npm(argv);
    if (exitCode === 0) return stdout.trim();
    if (DENIED.test(stderr)) {
      throw writeDenied(NPM_PATH_LINE.exec(stderr)?.[1] ?? "the npm global prefix");
    }
    const tail = stderr.trimEnd().split("\n").slice(-STDERR_TAIL_LINES);
    throw new CliError("NPM_FAILED", `npm ${args[0]} exited with code ${exitCode}.`, {
      hint: "Read npm's own words in details.stderr.",
      details: { argv: ["npm", ...argv], stderr: tail },
    });
  };

/** Where `npm install -g` puts a package under this prefix. */
export const globalDirOf = (prefix: string, name: string): string =>
  process.platform === "win32"
    ? join(prefix, "node_modules", name)
    : join(prefix, "lib", "node_modules", name);
