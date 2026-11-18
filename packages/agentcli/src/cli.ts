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
import { classify, errnoOf, type Failure } from "./errors.ts";
import { commandHelp, describeCommand, describeGroup, groupHelp, usageHint } from "./help.ts";
import type { ReadStdin } from "./input.ts";
import { invoke, type Runtime } from "./invoke.ts";
import {
  type DryRun,
  type ErrorBody,
  type Next,
  type Outcome,
  print,
  SIGNAL_EXIT,
  type SignalName,
} from "./output.ts";
import type { Replacement } from "./resource.ts";
import { commandIssues, commandLineIssue } from "./validate.ts";

export interface CliConfig {
  readonly name: string;
  readonly version: string;
  readonly commands: CommandTree;
}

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
  /** The bin's entry point: reads `process.argv`, writes to stdout and stderr, sets the exit code. */
  main(argv?: readonly string[]): Promise<void>;
}

interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Settles once what `err` wrote has left, so the data never overtakes it under `2>&1`. */
  flushed(): Promise<void>;
}

/** What surrounds a call: the process under `main`, the options under `run`. */
interface Host
  extends Pick<Runtime, "readStdin" | "env" | "envFile" | "fetch" | "signal" | "replaced"> {
  readonly isTTY: boolean;
}

interface Ended extends Omit<RunResult, "stdout" | "stderr"> {
  /** A signal ended the call past its grace; the command may still be running. */
  readonly cancelled: boolean;
}

interface Reply {
  readonly outcome: Outcome;
  /** The text a person sees on a TTY in place of the JSON. */
  readonly render?: ((data: unknown) => string) | undefined;
}

interface Called extends Reply {
  /** The command the words named, when they named one. */
  readonly command: Compiled | undefined;
}

const stdinOf = (stdin: string | undefined): ReadStdin =>
  stdin === undefined ? undefined : async () => stdin;

export function createCli(config: CliConfig): Cli {
  const tree = compileTree(config.commands);
  const { commands } = tree;
  const issues = [...tree.issues, ...commandIssues(commands)];
  if (issues.length > 0) {
    throw new Error(["Invalid command definitions:", ...issues.map((i) => `  ${i}`)].join("\n"));
  }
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
      return { outcome: { kind: "done", data: config.version }, render: String };
    }
    if (switches.has("schema")) {
      return { outcome: { kind: "done", data: describeGroup(config, under(path)) } };
    }
    return {
      outcome: {
        kind: "help",
        text: groupHelp({ ...config, helpAlias, envFile }, path, under(path)),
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
      return { outcome: { kind: "done", data: describeCommand(config, command) } };
    }
    if (switches.has("help")) {
      return { outcome: { kind: "help", text: commandHelp({ ...config, envFile }, command) } };
    }
    return undefined;
  }

  const lineOf = (definition: Command, input: Readonly<Record<string, unknown>>): string => {
    const named = tree.of(definition);
    if (!named) throw new Error("ctx.fail's run names a command that is not in this CLI.");
    const issue = commandLineIssue(named, input, labelOf(named.path));
    if (issue) throw new Error(`ctx.fail's run input for "${labelOf(named.path)}" ${issue}`);
    return offeredLine(config.name, named, input);
  };

  /** A thrown value as the failure the caller sees; a usage failure without a hint is told how to call the command. */
  function failureOf(error: unknown, path: readonly string[], command?: Compiled): Failure {
    const failure = classify(error, command?.errors ?? {}, labelOf(path));
    return failure.exit === "usage" && failure.hint === undefined
      ? { ...failure, hint: usageHint(config, path, command) }
      : failure;
  }

  async function call(
    argv: readonly string[],
    context: Omit<Runtime, "commandLine" | "cliName">,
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
      const reply = commandReply(command, parsed.switches, context.envFile);
      if (reply) return { ...reply, command };
      return {
        outcome: await invoke(command, parsed, label, {
          ...context,
          cliName: config.name,
          commandLine: lineOf,
        }),
        command,
        render: parsed.options.fields === undefined ? command.render : undefined,
      };
    } catch (error) {
      return { outcome: { kind: "failed", failure: failureOf(error, path, command) }, command };
    }
  }

  async function execute(argv: readonly string[], io: Io, host: Host): Promise<Ended> {
    const json = !host.isTTY || wantsJson(config.commands, argv, compiledAt);
    let ended = false;
    // A task the command left running may still log; the framework's own line must stay last on stderr.
    const log = (message: string) => {
      if (!ended) io.err(message);
    };
    const { outcome, command, render } = await call(argv, {
      log,
      readStdin: host.readStdin,
      env: host.env,
      envFile: host.envFile,
      fetch: host.fetch,
      signal: host.signal,
      replaced: host.replaced,
    });
    ended = true;
    const { stdout, stderr, ...rest } = print(outcome, {
      json,
      render,
      errors: command?.errors ?? {},
      label: command ? labelOf(command.path) : config.name,
    });
    stderr.forEach(io.err);
    if (stdout.length) await io.flushed();
    stdout.forEach(io.out);
    return { ...rest, cancelled: outcome.kind === "cancelled" };
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const { cancelled: _, ...ended } = await execute(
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
      try {
        const { exitCode, cancelled } = await execute(
          argv,
          {
            out: (text) => process.stdout.write(`${text}\n`),
            err: (text) => process.stderr.write(`${text}\n`),
            flushed: () => flushed(process.stderr),
          },
          {
            isTTY: Boolean(process.stdout.isTTY),
            readStdin: process.stdin.isTTY ? undefined : () => text(process.stdin),
            env: process.env,
            envFile: envFilePath(config, process.env),
            fetch,
            signal: cancel.signal,
            replaced: new Map(),
          },
        );
        process.exitCode = exitCode;
        // The command ignored the signal and may keep the process alive; the call is over.
        if (cancelled) {
          await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
          process.exit(exitCode);
        }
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

/** Settles once everything written to `stream` so far has left, or could not. */
const flushed = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise((resolve) => {
    stream.write("", () => resolve());
  });
