import { text } from "node:stream/consumers";
import { isatty } from "node:tty";

import { type Clock, monotonicClock, systemClock } from "./clock.ts";
import { hasHelpAlias, switchedOn } from "./command-line.ts";
import type { CommandTree } from "./command.ts";
import { type Compiled, compileTree } from "./compile.ts";
import { configDir, type EnvSource } from "./config-dir.ts";
import { SIGNAL_EXIT, type SignalName, signalOf, watchDeadline } from "./deadline.ts";
import { envFilePath, envSource } from "./env.ts";
import { createFetch } from "./fetch.ts";
import type { SwitchName } from "./global-flags.ts";
import {
  type CliDescription,
  commandHelp,
  describeCommand,
  describeGroup,
  type GroupMeta,
  groupHelp,
  usageHint,
} from "./help.ts";
import type { ReadStdin } from "./input.ts";
import { homeFolder, withUserHome } from "./internal/home.ts";
import { READY_SOCKET_VARIABLE } from "./internal/ready.ts";
import type { Relaunch } from "./internal/surroundings.ts";
import { type CallHost, call, type Catalog, labelOf, type Reply } from "./invoke.ts";
import type { DryRun, Next } from "./outcome.ts";
import { type ErrorBody, print } from "./output.ts";
import { type CliInfo, type CliPackage, readPackage } from "./package.ts";
import { fetchThroughEnvProxy } from "./proxy.ts";
import { signalReady } from "./ready.ts";
import type { Replacement } from "./resource.ts";
import { type OnRunEnd, type RunEndOutcome, reportRunEnd } from "./run-end.ts";
import { guardOutput } from "./stdio.ts";
import {
  isUpdateCheckCall,
  type LatestKnown,
  latestForVersion,
  runUpdateCheck,
  type UpdateCheckSite,
  updateCheckIn,
} from "./update-check.ts";
import { commandIssues } from "./validate.ts";

/** A CLI's version, given as is, or read with its docs folder from the nearest `package.json` above `packageFrom`, usually `import.meta.url`. */
export type CliConfig = {
  readonly name: string;
  /** One line on what the CLI is for, after its name and version in root help and in `--schema`. */
  readonly description?: string;
  readonly registry?: string;
  readonly commands: CommandTree;
  readonly onRunEnd?: OnRunEnd;
} & (
  | { readonly version: string; readonly packageFrom?: never }
  | { readonly packageFrom: string | URL; readonly version?: never }
);

export interface RunOptions {
  /** Text for a person instead of JSON, as when stdout is a terminal. Default false. */
  readonly isTTY?: boolean;
  /** What `--input -` reads, as piped stdin. Unset, stdin is a terminal and `--input -` fails. */
  readonly stdin?: string;
  /** The process environment the call sees. Default empty. */
  readonly env?: EnvSource;
  /** An env file a command that declares `env` also reads; the environment wins. Unset, no file is read. */
  readonly envFile?: string;
  /** What `ctx.fetch` sends with, to fake the server. Default the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Cancels the call, as `main` does on SIGINT or SIGTERM; abort it with `"SIGINT"` or `"SIGTERM"` as the reason. */
  readonly signal?: AbortSignal;
  /** Resources to swap for fakes: `[replace(db, fakeDb)]`. */
  readonly resources?: readonly Replacement[];
  /** What `ctx.clock` and a Job Command's wait read the time and sleep with, to run a long wait instantly. Default the system clock. */
  readonly clock?: Clock;
  readonly cwd?: string;
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** What stdout holds when the call succeeded in JSON mode; `null` when there is no data. */
  readonly data?: unknown;
  /** The Error Line's body when the call failed in JSON mode. */
  readonly error?: ErrorBody;
  /** The call that continues the result, when it has more, in JSON mode. */
  readonly next?: Next;
  /** The call a dry run hands back, in JSON mode. */
  readonly dryRun?: DryRun;
}

export interface Cli {
  /** Runs one call in-process without touching `process`. Use this in tests. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  /** The bin's entry point: reads `process.argv`, writes to stdout and stderr, and exits the process with the call's exit code. */
  main(argv?: readonly string[]): Promise<void>;
  /** What root `--schema` prints. */
  schema(): CliDescription;
  readonly info: CliInfo;
}

interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Settles once what `err` wrote has left, so the data never overtakes it under `2>&1`. */
  flushed(): Promise<void>;
}

interface Host extends Pick<
  CallHost,
  | "readStdin"
  | "env"
  | "envFile"
  | "signal"
  | "replaced"
  | "clock"
  | "waitClock"
  | "failedBeforeCall"
  | "cwd"
> {
  readonly isTTY: boolean;
  readonly relaunch: Relaunch | undefined;
  readonly home: string | undefined;
  readonly sendWith: (log: (message: string) => void) => typeof fetch;
}

type Ended = Omit<RunResult, "stdout" | "stderr">;

/** A CLI given a `version` has no package to read. */
function knownPackage(config: CliConfig): CliPackage {
  if (config.packageFrom === undefined) {
    const info = {
      name: config.name,
      version: config.version,
      packageName: null,
      packageDir: null,
      registry: config.registry ?? null,
      docs: null,
      changelog: null,
    };
    return { kind: "read", info, docs: null };
  }
  return readPackage(config.name, config.packageFrom, config.registry);
}

const issueSection = (title: string, issues: readonly string[]): string[] =>
  issues.length ? [title, ...issues.map((issue) => `  ${issue}`)] : [];

const stdinOf = (stdin: string | undefined): ReadStdin =>
  stdin === undefined ? undefined : async () => stdin;

const versionReply = (
  { name, version, docs, changelog }: CliInfo,
  known: LatestKnown,
  site: UpdateCheckSite | undefined,
): Reply => ({
  outcome: { kind: "done", data: { version, docs, changelog, ...known } },
  render: () =>
    [
      version,
      ...(docs === null ? [] : [`docs ${docs}`]),
      ...(changelog === null ? [] : [`changelog ${changelog}`]),
      ...(known.upToDate === false && site
        ? [`latest ${known.latest} — run \`${[name, ...site.path].join(" ")}\``]
        : []),
    ].join("\n"),
});

const UPDATE_CHECK_PATH = "check";

export function createCli(config: CliConfig): Cli {
  const known = knownPackage(config);
  const tree = compileTree(config.commands);
  const { commands } = tree;
  const issues = [...tree.issues, ...commandIssues(config.commands, tree)];
  if (issues.length > 0 || known.kind === "invalid") {
    throw new Error(
      [
        ...issueSection("Invalid command definitions:", issues),
        ...issueSection("Invalid package.json:", known.kind === "invalid" ? known.issues : []),
      ].join("\n"),
    );
  }
  const cli = known.info;
  const { description } = config;
  /** What a group's help and `--schema` say besides its commands: the docs folder only at the root. */
  const groupMeta = (path: readonly string[]): GroupMeta => ({
    ...cli,
    description,
    docs: path.length ? null : known.docs,
  });
  const byPath = new Map(commands.map((command) => [command.path.join(" "), command]));
  const compiledAt = (path: readonly string[]): Compiled | undefined => byPath.get(path.join(" "));
  const helpAlias = hasHelpAlias(config.commands);
  const site = updateCheckIn(config.commands);
  const under = (path: readonly string[]): Compiled[] =>
    commands.filter((command) => path.every((name, i) => command.path[i] === name));

  /** A group path is answered without a call: its help, its `--schema`, or `--version`. */
  const groupReplyFor =
    (host: Host) =>
    (
      path: readonly string[],
      switches: ReadonlySet<SwitchName>,
      envFile: string | undefined,
    ): Reply => {
      if (switches.has("version")) {
        const known = latestForVersion(cli, site, {
          env: host.env,
          home: host.home,
          now: () => host.clock.now(),
          relaunch: host.relaunch,
        });
        return versionReply(cli, known, site);
      }
      if (switches.has("schema")) {
        return {
          outcome: { kind: "done", data: describeGroup(groupMeta(path), under(path)) },
        };
      }
      return {
        outcome: {
          kind: "help",
          text: groupHelp({ ...groupMeta(path), helpAlias, envFile }, path, under(path)),
        },
      };
    };

  /** `--schema` and `--help` on a command, answered from the Compiled command without a call. */
  function commandReply(
    command: Compiled,
    switches: ReadonlySet<SwitchName>,
    envFile: string | undefined,
  ): Reply | undefined {
    if (switches.has("schema")) {
      return { outcome: { kind: "done", data: describeCommand(cli, command) } };
    }
    if (switches.has("help")) {
      return { outcome: { kind: "help", text: commandHelp({ ...cli, envFile }, command) } };
    }
    return undefined;
  }

  const catalogFor = (host: Host): Catalog => ({
    cli,
    commands: config.commands,
    compiledAt,
    compiledOf: (definition) => tree.of(definition),
    groupReply: groupReplyFor(host),
    commandReply,
  });

  async function checkForUpdate(checkSite: UpdateCheckSite, host: Host): Promise<void> {
    const checkTree = { [UPDATE_CHECK_PATH]: checkSite.check };
    const compiled = compileTree(checkTree);
    const checkCatalog: Catalog = {
      cli,
      commands: checkTree,
      compiledAt: (path) =>
        path.length === 1 && path[0] === UPDATE_CHECK_PATH
          ? compiled.of(checkSite.check)
          : undefined,
      compiledOf: (definition) => compiled.of(definition),
      groupReply: () => ({ outcome: { kind: "help", text: "" } }),
      commandReply: () => undefined,
    };
    const ignore = () => undefined;
    await runUpdateCheck(cli, checkSite, {
      env: host.env,
      home: host.home,
      signal: host.signal,
      clock: host.clock,
      waitClock: host.waitClock,
      run: async (signal) => {
        const argv = [UPDATE_CHECK_PATH];
        const { outcome } = await call(argv, checkCatalog, {
          ...host,
          signal,
          surroundings: {
            argv,
            env: host.env,
            isTTY: false,
            relaunch: undefined,
            fallbackHome: host.home,
          },
          log: ignore,
          fetch: host.sendWith(ignore),
          deadline: watchDeadline(signal, host.waitClock),
        });
        return outcome;
      },
    });
  }

  async function execute(argv: readonly string[], io: Io, host: Host): Promise<Ended> {
    if (site && cli.packageDir !== null && isUpdateCheckCall(argv, host.env)) {
      await checkForUpdate(site, host);
      return { exitCode: 0 };
    }
    const catalog = catalogFor(host);
    const { onRunEnd } = config;
    const timed = onRunEnd && { startedAt: host.clock.now(), startedWait: host.waitClock.now() };
    const json = !host.isTTY || switchedOn(config.commands, argv, compiledAt, "json");
    let ended = false;
    // A task the command left running may still log; the framework's own line must stay last on stderr.
    const log = (message: string) => {
      if (!ended) io.err(message);
    };
    const deadline = watchDeadline(host.signal, host.waitClock);
    const { outcome, path, command, render, wayBack, applied, dryRun } = await call(argv, catalog, {
      ...host,
      surroundings: {
        argv,
        env: host.env,
        isTTY: host.isTTY,
        relaunch: host.relaunch,
        fallbackHome: host.home,
      },
      log,
      fetch: host.sendWith(log),
      deadline,
    });
    ended = true;
    const { stdout, stderr, failed, ...rest } = print(outcome, {
      json,
      render,
      errors: command?.errors ?? {},
      label: labelOf(cli, command?.path ?? []),
      usage: usageHint(cli, path, command),
      started: wayBack,
      applied,
    });
    if (onRunEnd && timed) {
      const runOutcome: RunEndOutcome = failed
        ? { kind: "error", ...failed, exitCode: rest.exitCode }
        : { kind: "ok" };
      const grace = await deadline.runEnd({
        cancelled: outcome.kind === "cancelled",
        endsWithErrorLine: wayBack !== undefined || applied?.kind === "valid",
      });
      await reportRunEnd(
        onRunEnd,
        {
          command: command?.path ?? null,
          outcome: runOutcome,
          cliVersion: cli.version,
          startedAt: timed.startedAt,
          dryRun,
        },
        {
          startedWait: timed.startedWait,
          clock: host.clock,
          configDir: async () => {
            const source = await envSource(host.env, host.envFile, host.cwd);
            return () => configDir(cli, source);
          },
          log: io.err,
          fetchUnder: (signal, hookLog) => createFetch(host.sendWith(hookLog), signal, cli),
          measure: host.waitClock,
          grace,
        },
      );
    }
    stderr.forEach(io.err);
    if (stdout.length) await io.flushed();
    stdout.forEach(io.out);
    return rest;
  }

  return {
    info: cli,
    schema: () => describeGroup(groupMeta([]), commands),

    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const env = options.env ?? {};
      const cwd = options.cwd ?? process.cwd();
      const ended = await execute(
        argv,
        {
          out: (text) => out.push(text),
          err: (text) => err.push(text),
          flushed: async () => undefined,
        },
        {
          isTTY: options.isTTY ?? false,
          relaunch: undefined,
          home: homeFolder(env, cwd),
          readStdin: stdinOf(options.stdin),
          env,
          envFile: options.envFile,
          sendWith: () => options.fetch ?? fetch,
          signal: options.signal ?? new AbortController().signal,
          replaced: new Map(
            (options.resources ?? []).map(({ resource, value }) => [resource, value]),
          ),
          clock: options.clock ?? systemClock,
          waitClock: options.clock ?? monotonicClock,
          cwd,
        },
      );
      return { ...ended, stdout: out.join("\n"), stderr: err.join("\n") };
    },

    async main(argv = process.argv.slice(2)) {
      guardOutput(process.stdout);
      guardOutput(process.stderr);
      const cancel = new AbortController();
      // A second signal means the caller will not wait for dispose.
      const onSignal = (signal: SignalName) => {
        if (cancel.signal.aborted) process.exit(SIGNAL_EXIT[signal]);
        cancel.abort(signal);
      };
      const onSigint = () => onSignal("SIGINT");
      const onSigterm = () => onSignal("SIGTERM");
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);
      const readySocket = process.env[READY_SOCKET_VARIABLE];
      Reflect.deleteProperty(process.env, READY_SOCKET_VARIABLE);
      const notReady =
        readySocket === undefined ? undefined : await signalReady(readySocket, cancel.signal);
      // A signal while output waits on a reader ends the call, as a cancelled one ends.
      const settled = async (stream: NodeJS.WriteStream): Promise<void> => {
        if ((await flushedWithin(stream, cancel.signal)) === "signal") {
          process.exit(SIGNAL_EXIT[signalOf(cancel.signal)]);
        }
      };
      const env = withUserHome(process.env, process.cwd());
      try {
        const { exitCode } = await execute(
          argv,
          {
            out: (text) => process.stdout.write(`${text}\n`),
            err: (text) => process.stderr.write(`${text}\n`),
            flushed: () => settled(process.stderr),
          },
          {
            isTTY: isatty(process.stdout.fd),
            relaunch: relaunchOf(process.argv[1]),
            home: env.HOME,
            readStdin: process.stdin.isTTY ? undefined : () => text(process.stdin),
            env,
            envFile: envFilePath(config, env),
            sendWith: (log) => fetchThroughEnvProxy(process.env, log),
            signal: cancel.signal,
            replaced: new Map(),
            clock: systemClock,
            waitClock: monotonicClock,
            cwd: process.cwd(),
            ...(notReady && { failedBeforeCall: notReady }),
          },
        );
        process.exitCode = exitCode;
        await Promise.all([settled(process.stdout), settled(process.stderr)]);
        // What the call left running, a cancelled command or a dispose past its grace, must not keep the process alive.
        process.exit(exitCode);
      } finally {
        process.off("SIGINT", onSigint);
        process.off("SIGTERM", onSigterm);
      }
    },
  };
}

const relaunchOf = (entry: string | undefined): Relaunch | undefined =>
  entry === undefined
    ? undefined
    : { command: process.execPath, args: [...process.execArgv, entry] };

/** How long output waits for a reader to take what was written before it, so one that never reads cannot hold the call. */
const FLUSH_GRACE_MS = 500;

/** Settles once everything written to `stream` so far has left or could not, once `FLUSH_GRACE_MS` passes, or once the signal fires meanwhile. */
function flushedWithin(
  stream: NodeJS.WriteStream,
  signal: AbortSignal,
): Promise<"flushed" | "late" | "signal"> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: () => void = () => undefined;
  return new Promise<"flushed" | "late" | "signal">((resolve) => {
    stream.write("", () => resolve("flushed"));
    timer = setTimeout(() => resolve("late"), FLUSH_GRACE_MS);
    onAbort = () => resolve("signal");
    signal.addEventListener("abort", onAbort, { once: true });
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  });
}
