import { type ChildProcess, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { CliError, defineResource, type Resource } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { AgentcliField } from "./declared.ts";
import { packageNotFound, skillInvalid, writeDenied } from "./errors.ts";
import { parseJson } from "./json.ts";
import type { Package } from "./package.ts";
import { SEMVER } from "./version.ts";

export interface NpmOutcome {
  /** npm's exit code, or null when a signal ended it. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs npm with these arguments and resolves with how it ended; it never rejects on a non-zero exit. */
export type NpmRun = (args: readonly string[]) => Promise<NpmOutcome>;

const NPM_NOT_FOUND = 127;
const NPM_KILL_GRACE_MS = 1000;

// What setup reads from npm's stdout and stderr depends on these, which an Operator's environment or .npmrc may change; a call that sets one itself keeps its own.
const PINNED_CONFIG = [
  "--dry-run=false",
  "--json=false",
  "--parseable=false",
  "--color=false",
  "--loglevel=notice",
  "--update-notifier=false",
  "--audit=false",
  "--fund=false",
];

const END_OF_OPTIONS = "--";

const configKeyOf = (flag: string): string => flag.slice(2).split("=")[0] ?? "";

const pinned = (args: readonly string[]): string[] => {
  const end = args.indexOf(END_OF_OPTIONS);
  const options = end === -1 ? args : args.slice(0, end);
  const set = new Set(options.filter((arg) => arg.startsWith("--")).map(configKeyOf));
  const pins = PINNED_CONFIG.filter((pin) => !set.has(configKeyOf(pin)));
  return end === -1 ? [...args, ...pins] : [...options, ...pins, ...args.slice(end)];
};

// npm's launcher scripts differ per platform; its CLI module sits beside the Node that ships it.
const npmCliBesideNode = (): string => {
  const bin = dirname(process.execPath);
  return process.platform === "win32"
    ? join(bin, "node_modules", "npm", "bin", "npm-cli.js")
    : realpathSync(join(bin, "npm"));
};

const IS_WINDOWS = process.platform === "win32";

// npm's lifecycle scripts are its children, so a signal goes to npm's process group, or its tree on Windows.
const signalTree = (
  child: ChildProcess,
  signal: NodeJS.Signals,
  log: (message: string) => void,
) => {
  const { pid } = child;
  if (pid === undefined) return;
  if (IS_WINDOWS) {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on(
      "error",
      (error) => log(`Could not stop npm (pid ${pid}): ${error.message}`),
    );
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
};

const notStarted = (stderr: string): NpmOutcome => ({ code: NPM_NOT_FOUND, stdout: "", stderr });

const npmBesideNode =
  (signal: AbortSignal, log: (message: string) => void): NpmRun =>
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
      const child = spawn(process.execPath, [cli, ...pinned(args)], {
        stdio: ["ignore", "pipe", "pipe"],
        detached: !IS_WINDOWS,
        windowsHide: true,
      });
      let killTimer: NodeJS.Timeout | undefined;
      let killed = false;
      // Once, so a later kill cannot reach another group that reused the PGID.
      const kill = () => {
        if (killed) return;
        killed = true;
        signalTree(child, "SIGKILL", log);
      };
      // npm ignores SIGTERM while it waits on a tarball, so it is killed once the grace runs out.
      const stop = () => {
        signalTree(child, "SIGTERM", log);
        killTimer = setTimeout(kill, NPM_KILL_GRACE_MS);
      };
      const settle = (outcome: NpmOutcome) => {
        clearTimeout(killTimer);
        if (signal.aborted) kill();
        signal.removeEventListener("abort", stop);
        resolve(outcome);
      };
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
        settle({ code: NPM_NOT_FOUND, stdout, stderr: `${stderr}${error.message}` });
      });
      child.on("close", (code) => settle({ code, stdout, stderr }));
    });
  };

/** The npm beside the running Node, which `setup` runs; a cancelled call sends it SIGTERM, then SIGKILL after 1 s, and waits for it to exit. Replace it in a test with `replace(npm, fake)`. */
export const npm: Resource<
  NpmRun,
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
> = defineResource({ create: ({ signal, log }) => npmBesideNode(signal, log) });

const STDERR_TAIL_LINES = 20;
const Version = z.string().regex(SEMVER);
const DENIED = /\bE(?:ACCES|PERM)\b/;
const NPM_PATH_LINE = /^npm (?:error|ERR!) path (.+)$/m;
const NOT_FOUND = /^npm (?:error|ERR!) code E404$/m;

// npm redacts UUID-like strings in all it prints, `npm prefix -g` included, but not what a child of `npm exec`
// prints. Global mode skips a project's .npmrc and workspaces, and the pinned shell matches the command's syntax:
// sh's printf prints the value verbatim where echo may read backslashes, and cmd's quotes keep `&` literal.
const PRINT_GLOBAL_PREFIX =
  process.platform === "win32"
    ? ["exec", "-g", "--script-shell=cmd.exe", "-c", 'echo "%npm_config_global_prefix%"']
    : ["exec", "-g", "--script-shell=/bin/sh", "-c", `printf '%s\\n' "$npm_config_global_prefix"`];

const CMD_QUOTED = /^"(.*)"$/;
const LAST_NEWLINE = /\r?\n$/;

const printedPrefix = (stdout: string): string =>
  process.platform === "win32" ? stdout.replace(CMD_QUOTED, "$1") : stdout;

export const globalDirOf = (prefix: string, name: string): string =>
  process.platform === "win32"
    ? join(prefix, "node_modules", name)
    : join(prefix, "lib", "node_modules", name);

export interface PackageNpm {
  latestVersion(): Promise<string>;
  /** The Skill folders `version` declares in its `agentcli.skills`, read from the registry. */
  skillsOf(version: string): Promise<readonly string[]>;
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
  const unreadable = (args: readonly string[], expected: string, stdout: string): CliError =>
    new CliError("NPM_FAILED", `npm did not print ${expected}.`, {
      hint: "Read what npm printed in details.stdout.",
      details: { argv: ["npm", ...args, ...pkg.registryFlags], stdout },
    });
  const stdoutOf = async (args: readonly string[]): Promise<string> => {
    const outcome = await call(args);
    if (outcome.code !== 0) throw failed(args, outcome);
    return outcome.stdout;
  };

  return {
    latestVersion: async () => {
      const args = ["view", "-g", `${pkg.name}@latest`, "version"];
      const outcome = await call(args);
      if (outcome.code === 0) {
        const stdout = outcome.stdout.trim();
        if (!Version.safeParse(stdout).success) throw unreadable(args, "one version", stdout);
        return stdout;
      }
      if (NOT_FOUND.test(outcome.stderr)) throw packageNotFound(pkg.name, pkg.registry);
      throw failed(args, outcome);
    },
    skillsOf: async (version) => {
      const args = ["view", "-g", `${pkg.name}@${version}`, "agentcli", "--json"];
      const stdout = (await stdoutOf(args)).trim();
      if (stdout === "") return [];
      // npm 12 prints a field of one version as a one-element array; earlier npm prints the value itself.
      const json = parseJson(stdout);
      if (json === undefined) throw unreadable(args, "the agentcli field as JSON", stdout);
      const field = Array.isArray(json) && json.length === 1 ? json[0] : json;
      const parsed = AgentcliField.safeParse(field);
      if (!parsed.success) {
        const issues = parsed.error.issues.map(
          (issue) =>
            `agentcli${issue.path.map((key) => `.${String(key)}`).join("")}: ${issue.message}`,
        );
        throw skillInvalid(issues, `${pkg.name}@${version} on the registry`);
      }
      return parsed.data.skills ?? [];
    },
    globalPrefix: async () => {
      const stdout = (await stdoutOf(PRINT_GLOBAL_PREFIX)).replace(LAST_NEWLINE, "");
      const prefix = printedPrefix(stdout);
      if (prefix.includes("\n") || !isAbsolute(prefix)) {
        throw unreadable(PRINT_GLOBAL_PREFIX, "one absolute path as its global prefix", stdout);
      }
      return prefix;
    },
    install: async (version) => {
      await stdoutOf(["install", "-g", `${pkg.name}@${version}`]);
    },
  };
};
