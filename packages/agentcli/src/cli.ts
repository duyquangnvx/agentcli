import { text } from "node:stream/consumers";
import { isatty } from "node:tty";

import { GROUP_GRAMMAR, hasHelpAlias, read, resolve, switchedOn } from "./command-line.ts";
import { type CommandTree, isCommand } from "./command.ts";
import { type Compiled, compileTree, type SwitchName } from "./compile.ts";
import { configDir, type EnvSource } from "./config-dir.ts";
import { envFilePath, envSource } from "./env.ts";
import { type CliError, classify, type WayBack } from "./errors.ts";
import { createFetch } from "./fetch.ts";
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
import { invoke, type Runtime } from "./invoke.ts";
import { type Clock, monotonicClock, systemClock } from "./job.ts";
import {
  type DryRun,
  type ErrorBody,
  type Next,
  type Outcome,
  print,
  SIGNAL_EXIT,
  type SignalName,
} from "./output.ts";
import { type CliInfo, type CliPackage, readPackage } from "./package.ts";
import { fetchThroughEnvProxy } from "./proxy.ts";
import { READY_SOCKET_VARIABLE, signalReady } from "./ready.ts";
import type { Replacement } from "./resource.ts";
import { type OnRunEnd, RUN_END_GRACE_MS, type RunEndOutcome, reportRunEnd } from "./run-end.ts";
import {
  ABORT_GRACE_MS,
  Cancelled,
  SHUTDOWN_GRACE_MS,
  signalOf,
  watchCancellation,
} from "./scope.ts";
import { guardOutput } from "./stdio.ts";
import { commandIssues } from "./validate.ts";

/** A CLI's version, given as is, or read from the `package.json` in `packageDir` with its docs folder. */
export type CliConfig = {
  readonly name: string;
  /** One line on what the CLI is for, after its name and version in root help and in `--schema`. */
  readonly description?: string;
  readonly commands: CommandTree;
  readonly onRunEnd?: OnRunEnd;
} & (
  | { readonly version: string; readonly packageDir?: never }
  | { readonly packageDir: string; readonly version?: never }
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
}

interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Settles once what `err` wrote has left, so the data never overtakes it under `2>&1`. */
  flushed(): Promise<void>;
}

/** What surrounds a call: the process under `main`, the options under `run`. */
interface Host extends Pick<
  Runtime,
  "readStdin" | "env" | "envFile" | "signal" | "replaced" | "clock" | "waitClock"
> {
  readonly isTTY: boolean;
  readonly sendWith: (log: (message: string) => void) => typeof fetch;
  readonly failedBeforeCall?: CliError;
}

type Ended = Omit<RunResult, "stdout" | "stderr">;

interface Reply {
  readonly outcome: Outcome;
  /** The text a person sees on a TTY in place of the JSON. */
  readonly render?: ((data: unknown) => string) | undefined;
}

interface Called extends Reply {
  /** The words that named a command or group, as far as they resolved. */
  readonly path: readonly string[];
  /** The command the words named, when they named one. */
  readonly command: Compiled | undefined;
}

/** A job a write job's `apply` started, and the command that started it. */
interface Started {
  readonly command: Compiled;
  readonly way: WayBack;
}

interface CallWatch {
  resolved(command: Compiled): void;
  read(switches: ReadonlySet<SwitchName>): void;
  start(command: Compiled, way: WayBack): void;
}

/** A CLI given a `version` has no package to read. */
function knownPackage(config: CliConfig): CliPackage {
  if (config.packageDir === undefined) {
    const info = {
      name: config.name,
      version: config.version,
      packageName: null,
      packageDir: null,
      docs: null,
      changelog: null,
    };
    return { kind: "read", info, docs: null };
  }
  return readPackage(config.name, config.packageDir);
}

const issueSection = (title: string, issues: readonly string[]): string[] =>
  issues.length ? [title, ...issues.map((issue) => `  ${issue}`)] : [];

const stdinOf = (stdin: string | undefined): ReadStdin =>
  stdin === undefined ? undefined : async () => stdin;

const versionReply = ({ version, docs, changelog }: CliInfo): Reply => ({
  outcome: { kind: "done", data: { version, docs, changelog } },
  render: () =>
    [
      version,
      ...(docs === null ? [] : [`docs ${docs}`]),
      ...(changelog === null ? [] : [`changelog ${changelog}`]),
    ].join("\n"),
});

export function createCli(config: CliConfig): Cli {
  const known = knownPackage(config);
  const tree = compileTree(config.commands);
  const { commands } = tree;
  const issues = [...tree.issues, ...commandIssues(commands)];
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
  const under = (path: readonly string[]): Compiled[] =>
    commands.filter((command) => path.every((name, i) => command.path[i] === name));
  const labelOf = (path: readonly string[]): string => [config.name, ...path].join(" ");

  /** A group path is answered without a call: its help, its `--schema`, or `--version`. */
  function groupReply(
    path: readonly string[],
    switches: ReadonlySet<SwitchName>,
    envFile: string | undefined,
  ): Reply {
    if (switches.has("version")) {
      return versionReply(cli);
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
  }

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

  async function call(
    argv: readonly string[],
    context: Omit<Runtime, "compiledOf" | "cli" | "onStarted">,
    watch: CallWatch,
  ): Promise<Called> {
    let command: Compiled | undefined;
    let path: readonly string[] = [];
    try {
      const resolved = resolve(config.commands, argv, config.name);
      const { node, rest } = resolved;
      path = resolved.path;
      const label = labelOf(path);
      command = isCommand(node) ? compiledAt(path) : undefined;
      if (command) watch.resolved(command);
      const words = read(command ?? GROUP_GRAMMAR, rest, label);
      watch.read(words.ok ? words.parsed.switches : words.switches);
      if (!words.ok) throw words.failure;
      const { parsed } = words;
      if (!command) return { ...groupReply(path, parsed.switches, context.envFile), path, command };
      const called = command;
      const reply = commandReply(command, parsed.switches, context.envFile);
      if (reply) return { ...reply, path, command };
      return {
        outcome: await invoke(command, parsed, label, {
          ...context,
          cli,
          compiledOf: (definition) => tree.of(definition),
          onStarted: (way) => watch.start(called, way),
        }),
        path,
        command,
        render: parsed.options.fields === undefined ? command.render : undefined,
      };
    } catch (error) {
      if (error instanceof Cancelled) {
        return { outcome: { kind: "cancelled", signal: error.signal }, path, command };
      }
      const failure = classify(error, command?.errors ?? {}, labelOf(path));
      return { outcome: { kind: "failed", failure }, path, command };
    }
  }

  const endedBeforeCall = (error: CliError): Called => ({
    outcome: { kind: "failed", failure: classify(error, {}, config.name) },
    path: [],
    command: undefined,
  });

  async function execute(argv: readonly string[], io: Io, host: Host): Promise<Ended> {
    const { onRunEnd } = config;
    const timed = onRunEnd && { startedAt: host.clock.now(), startedWait: host.waitClock.now() };
    const json = !host.isTTY || switchedOn(config.commands, argv, compiledAt, "json");
    let ended = false;
    // A task the command left running may still log; the framework's own line must stay last on stderr.
    const log = (message: string) => {
      if (!ended) io.err(message);
    };
    const send = host.sendWith(log);
    const cancellation = watchCancellation(host.signal, onRunEnd && host.waitClock);
    // Once a write job's apply started a job, every way the call ends points back at it.
    let started: Started | undefined;
    let resolved: Compiled | undefined;
    let dryRun = false;
    const watch: CallWatch = {
      resolved: (command) => {
        resolved = command;
      },
      read: (switches) => {
        dryRun = switches.has("dryRun");
      },
      start: (command, way) => {
        started = { command, way };
      },
    };
    const called = host.failedBeforeCall
      ? endedBeforeCall(host.failedBeforeCall)
      : await Promise.race([
          call(
            argv,
            {
              log,
              readStdin: host.readStdin,
              env: host.env,
              envFile: host.envFile,
              fetch: send,
              signal: host.signal,
              replaced: host.replaced,
              cancellation,
              clock: host.clock,
              waitClock: host.waitClock,
            },
            watch,
          ),
          cancellation.expired.then((cancelled): Called =>
            started
              ? { outcome: cancelled, path: started.command.path, command: started.command }
              : { outcome: cancelled, path: [], command: undefined },
          ),
        ]);
    cancellation.stop();
    ended = true;
    const { outcome, path, command, render } = called;
    const { stdout, stderr, failed, ...rest } = print(outcome, {
      json,
      render,
      errors: command?.errors ?? {},
      label: command ? labelOf(command.path) : config.name,
      usage: usageHint(cli, path, command),
      started: started?.way,
    });
    if (onRunEnd && timed) {
      const runOutcome: RunEndOutcome = failed
        ? { kind: "error", ...failed, exitCode: rest.exitCode }
        : { kind: "ok" };
      const graceMs = outcome.kind === "cancelled" && !started ? SHUTDOWN_GRACE_MS : ABORT_GRACE_MS;
      const graceLeftMs = () => {
        const at = cancellation.signalledAt();
        return at === undefined ? Infinity : graceMs - (host.waitClock.now() - at);
      };
      await settledWithin(cancellation.drained(), graceLeftMs());
      await reportRunEnd(
        onRunEnd,
        {
          command: (command ?? resolved)?.path ?? null,
          outcome: runOutcome,
          cliVersion: cli.version,
          startedAt: timed.startedAt,
          dryRun,
        },
        {
          startedWait: timed.startedWait,
          clock: host.clock,
          configDir: async () => configDir(cli, await envSource(host.env, host.envFile)),
          log: io.err,
          fetchUnder: (signal, hookLog) => createFetch(host.sendWith(hookLog), signal, cli),
          measure: host.waitClock,
          budgetMs: Math.max(0, Math.min(RUN_END_GRACE_MS, graceLeftMs())),
        },
      );
    }
    stderr.forEach(io.err);
    if (stdout.length) await io.flushed();
    stdout.forEach(io.out);
    return rest;
  }

  return {
    schema: () => describeGroup(groupMeta([]), commands),

    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const ended = await execute(
        argv,
        {
          out: (text) => out.push(text),
          err: (text) => err.push(text),
          flushed: async () => undefined,
        },
        {
          isTTY: options.isTTY ?? false,
          readStdin: stdinOf(options.stdin),
          env: options.env ?? {},
          envFile: options.envFile,
          sendWith: () => options.fetch ?? fetch,
          signal: options.signal ?? new AbortController().signal,
          replaced: new Map(
            (options.resources ?? []).map(({ resource, value }) => [resource, value]),
          ),
          clock: options.clock ?? systemClock,
          waitClock: options.clock ?? monotonicClock,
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
            readStdin: process.stdin.isTTY ? undefined : () => text(process.stdin),
            env: process.env,
            envFile: envFilePath(config, process.env),
            sendWith: (log) => fetchThroughEnvProxy(process.env, log),
            signal: cancel.signal,
            replaced: new Map(),
            clock: systemClock,
            waitClock: monotonicClock,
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

async function settledWithin(work: Promise<void>, ms: number): Promise<void> {
  if (ms === Infinity) return work;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, ms));
  });
  try {
    await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
