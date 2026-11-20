import { text } from "node:stream/consumers";
import { type Command, type CommandTree, isCommand } from "./command.ts";
import {
  GROUP_GRAMMAR,
  hasHelpAlias,
  offeredLine,
  parse,
  resolve,
  wantsJson,
} from "./command-line.ts";
import { type Compiled, compileTree, type SwitchName } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { envFilePath } from "./env.ts";
import { classify, errnoOf, type Failure, JobStarted, type WayBack } from "./errors.ts";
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
import { type CliPackage, readPackage } from "./package.ts";
import type { Replacement } from "./resource.ts";
import { Cancelled, signalOf, watchCancellation } from "./scope.ts";
import { commandIssues, commandLineIssue } from "./validate.ts";

/** A CLI's version, given as is, or read from the `package.json` in `packageDir` with its docs folder. */
export type CliConfig = {
  readonly name: string;
  /** One line on what the CLI is for, after its name and version in root help and in `--schema`. */
  readonly description?: string;
  readonly commands: CommandTree;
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
interface Host
  extends Pick<
    Runtime,
    "readStdin" | "env" | "envFile" | "fetch" | "signal" | "replaced" | "clock" | "waitClock"
  > {
  readonly isTTY: boolean;
}

type Ended = Omit<RunResult, "stdout" | "stderr">;

interface Reply {
  readonly outcome: Outcome;
  /** The text a person sees on a TTY in place of the JSON. */
  readonly render?: ((data: unknown) => string) | undefined;
}

interface Called extends Reply {
  /** The command the words named, when they named one. */
  readonly command: Compiled | undefined;
}

/** A job a write job's `apply` started, and the command that started it. */
interface Started {
  readonly command: Compiled;
  readonly way: WayBack;
}

interface JobWatch {
  start(command: Compiled, way: WayBack): void;
  started(): Started | undefined;
}

/** A CLI given a `version` has no package to read. */
function knownPackage(config: CliConfig): CliPackage {
  if (config.packageDir === undefined) {
    const info = { name: config.name, version: config.version, packageDir: null, docs: null };
    return { kind: "read", info, docs: null };
  }
  return readPackage(config.name, config.packageDir);
}

const issueSection = (title: string, issues: readonly string[]): string[] =>
  issues.length ? [title, ...issues.map((issue) => `  ${issue}`)] : [];

const stdinOf = (stdin: string | undefined): ReadStdin =>
  stdin === undefined ? undefined : async () => stdin;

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
      return { outcome: { kind: "done", data: cli.version }, render: String };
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

  const lineOf = (definition: Command, input: Readonly<Record<string, unknown>>): string => {
    const named = tree.of(definition);
    if (!named) throw new Error("A fail's run names a command that is not in this CLI.");
    const issue = commandLineIssue(named, input, labelOf(named.path));
    if (issue) throw new Error(`A fail's run input for "${labelOf(named.path)}" ${issue}`);
    return offeredLine(config.name, named, input);
  };

  /** A thrown value as the failure the caller sees; a usage failure without a hint is told how to call the command. */
  function failureOf(
    error: unknown,
    path: readonly string[],
    command?: Compiled,
    way?: WayBack,
  ): Failure {
    // Once a write job's apply started a job, a failure points back at it, never at the write.
    const failed = way ? new JobStarted(error, way) : error;
    const failure = classify(failed, command?.errors ?? {}, labelOf(path));
    return failure.exit === "usage" && failure.hint === undefined
      ? { ...failure, hint: usageHint(cli, path, command) }
      : failure;
  }

  async function call(
    argv: readonly string[],
    context: Omit<Runtime, "commandLine" | "cli" | "onStarted">,
    job: JobWatch,
  ): Promise<Called> {
    let command: Compiled | undefined;
    let path: readonly string[] = [];
    try {
      const resolved = resolve(config.commands, argv, config.name);
      const { node, rest } = resolved;
      path = resolved.path;
      const label = labelOf(path);
      command = isCommand(node) ? compiledAt(path) : undefined;
      const parsed = parse(command ?? GROUP_GRAMMAR, rest, label);
      if (!command) return { ...groupReply(path, parsed.switches, context.envFile), command };
      const called = command;
      const reply = commandReply(command, parsed.switches, context.envFile);
      if (reply) return { ...reply, command };
      return {
        outcome: await invoke(command, parsed, label, {
          ...context,
          cli,
          commandLine: lineOf,
          onStarted: (way) => job.start(called, way),
        }),
        command,
        render: parsed.options.fields === undefined ? command.render : undefined,
      };
    } catch (error) {
      if (error instanceof Cancelled) {
        const started = job.started()?.way;
        return { outcome: { kind: "cancelled", signal: error.signal, started }, command };
      }
      const failure = failureOf(error, path, command, job.started()?.way);
      return { outcome: { kind: "failed", failure }, command };
    }
  }

  async function execute(argv: readonly string[], io: Io, host: Host): Promise<Ended> {
    const json = !host.isTTY || wantsJson(config.commands, argv, compiledAt);
    let ended = false;
    // A task the command left running may still log; the framework's own line must stay last on stderr.
    const log = (message: string) => {
      if (!ended) io.err(message);
    };
    const cancellation = watchCancellation(host.signal);
    // Once a write job's apply started a job, every way the call ends points back at it.
    let started: Started | undefined;
    const job: JobWatch = {
      start: (command, way) => {
        started = { command, way };
      },
      started: () => started,
    };
    const called = await Promise.race([
      call(
        argv,
        {
          log,
          readStdin: host.readStdin,
          env: host.env,
          envFile: host.envFile,
          fetch: host.fetch,
          signal: host.signal,
          replaced: host.replaced,
          cancellation,
          clock: host.clock,
          waitClock: host.waitClock,
        },
        job,
      ),
      cancellation.expired.then(
        (cancelled): Called =>
          started
            ? { outcome: { ...cancelled, started: started.way }, command: started.command }
            : { outcome: cancelled, command: undefined },
      ),
    ]);
    cancellation.stop();
    ended = true;
    const { outcome, command, render } = called;
    const { stdout, stderr, ...rest } = print(outcome, {
      json,
      render,
      errors: command?.errors ?? {},
      label: command ? labelOf(command.path) : config.name,
      started: started?.way,
    });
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
          fetch: options.fetch ?? fetch,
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
      dropEpipe(process.stdout);
      dropEpipe(process.stderr);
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
            isTTY: Boolean(process.stdout.isTTY),
            readStdin: process.stdin.isTTY ? undefined : () => text(process.stdin),
            env: process.env,
            envFile: envFilePath(config, process.env),
            fetch,
            signal: cancel.signal,
            replaced: new Map(),
            clock: systemClock,
            waitClock: monotonicClock,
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

const guarded = new WeakSet<NodeJS.WriteStream>();

// A reader that closes the pipe early, such as `| head`, has what it wanted; the call keeps its own exit code.
function dropEpipe(stream: NodeJS.WriteStream): void {
  if (guarded.has(stream)) return;
  guarded.add(stream);
  stream.on("error", (error) => {
    if (errnoOf(error) !== "EPIPE") throw error;
  });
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
