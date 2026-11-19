import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { CliError, defineResource, type Resource } from "@duyquangnvx/agentcli";
import { packageNotFound, writeDenied } from "./errors.ts";
import type { Package } from "./package.ts";

export interface NpmOutcome {
  /** npm's exit code, or null when a signal ended it. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs npm with these arguments and resolves with how it ended; it never rejects on a non-zero exit. */
export type NpmRun = (args: readonly string[]) => Promise<NpmOutcome>;

const NPM_NOT_FOUND = 127;

// npm's launcher scripts differ per platform; its CLI module sits beside the Node that ships it.
const npmCliBesideNode = (): string => {
  const bin = dirname(process.execPath);
  return process.platform === "win32"
    ? join(bin, "node_modules", "npm", "bin", "npm-cli.js")
    : realpathSync(join(bin, "npm"));
};

const notStarted = (stderr: string): NpmOutcome => ({ code: NPM_NOT_FOUND, stdout: "", stderr });

export const npmBesideNode =
  (signal: AbortSignal): NpmRun =>
  (args) => {
    if (signal.aborted) return Promise.resolve({ code: null, stdout: "", stderr: "" });
    let cli: string;
    try {
      cli = npmCliBesideNode();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return Promise.resolve(notStarted(`No npm beside ${process.execPath}: ${reason}`));
    }
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [cli, ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stop = () => child.kill("SIGTERM");
      signal.addEventListener("abort", stop, { once: true });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        signal.removeEventListener("abort", stop);
        resolve({ code: NPM_NOT_FOUND, stdout, stderr: `${stderr}${error.message}` });
      });
      child.on("close", (code) => {
        signal.removeEventListener("abort", stop);
        resolve({ code, stdout, stderr });
      });
    });
  };

/** The npm beside the running Node, which `setup` runs; a cancelled call sends it SIGTERM and waits for it to exit. Replace it in a test with `replace(npm, fake)`. */
export const npm: Resource<
  NpmRun,
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
> = defineResource({ create: ({ signal }) => npmBesideNode(signal) });

const STDERR_TAIL_LINES = 20;
const DENIED = /\bE(?:ACCES|PERM)\b/;
const NPM_PATH_LINE = /^npm (?:error|ERR!) path (.+)$/m;
const NOT_FOUND = /^npm (?:error|ERR!) code E404$/m;

// npm redacts UUID-like strings in all it prints, `npm prefix -g` included, but not what a child of `npm exec`
// prints. Global mode skips a project's .npmrc and workspaces, and the pinned shell matches the echo's syntax.
const PRINT_GLOBAL_PREFIX =
  process.platform === "win32"
    ? ["exec", "-g", "--script-shell=cmd.exe", "-c", "echo %npm_config_global_prefix%"]
    : ["exec", "-g", "--script-shell=/bin/sh", "-c", 'echo "$npm_config_global_prefix"'];

export interface PackageNpm {
  latestVersion(): Promise<string>;
  globalPrefix(): Promise<string>;
  install(version: string): Promise<void>;
}

export interface NpmCalls {
  readonly run: NpmRun;
  readonly pkg: Package;
  readonly signal: AbortSignal;
  readonly cliName: string;
}

const signalName = (signal: AbortSignal): "SIGINT" | "SIGTERM" =>
  signal.reason === "SIGINT" ? "SIGINT" : "SIGTERM";

export const packageNpm = ({ run, pkg, signal, cliName }: NpmCalls): PackageNpm => {
  const call = async (args: readonly string[]): Promise<NpmOutcome> => {
    const argv = [...args, ...pkg.registryFlags];
    const outcome = await run(argv);
    if (signal.aborted) {
      const name = signalName(signal);
      throw new CliError("NPM_FAILED", `npm ${argv[0]} was stopped by ${name}.`, {
        hint: `The install may be partial: re-run \`${cliName} setup\`.`,
        details: { argv: ["npm", ...argv], signal: name },
      });
    }
    return outcome;
  };
  const failed = (argv: readonly string[], { code, stderr }: NpmOutcome): CliError => {
    if (DENIED.test(stderr)) {
      return writeDenied(NPM_PATH_LINE.exec(stderr)?.[1] ?? "the npm global prefix");
    }
    const tail = stderr.trimEnd().split("\n").slice(-STDERR_TAIL_LINES);
    return new CliError("NPM_FAILED", `npm ${argv[0]} exited with code ${code}.`, {
      hint: "Read npm's own words in details.stderr.",
      details: { argv: ["npm", ...argv, ...pkg.registryFlags], stderr: tail },
    });
  };
  const stdoutOf = async (args: readonly string[]): Promise<string> => {
    const outcome = await call(args);
    if (outcome.code !== 0) throw failed(args, outcome);
    return outcome.stdout.trim();
  };

  return {
    latestVersion: async () => {
      const args = ["view", `${pkg.name}@latest`, "version"];
      const outcome = await call(args);
      if (outcome.code === 0) return outcome.stdout.trim();
      if (NOT_FOUND.test(outcome.stderr)) throw packageNotFound(pkg.name, pkg.registry);
      throw failed(args, outcome);
    },
    globalPrefix: async () => {
      const stdout = await stdoutOf(PRINT_GLOBAL_PREFIX);
      if (stdout.includes("\n") || !isAbsolute(stdout)) {
        throw new CliError(
          "NPM_FAILED",
          "npm did not print one absolute path as its global prefix.",
          {
            hint: "Read what npm printed in details.stdout.",
            details: { argv: ["npm", ...PRINT_GLOBAL_PREFIX, ...pkg.registryFlags], stdout },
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
