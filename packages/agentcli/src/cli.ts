import { type CommandTree, isCommand } from "./command.ts";
import { parse, resolve, wantsJson } from "./command-line.ts";
import { type Compiled, compileTree } from "./compile.ts";
import { classify, frameworkError } from "./errors.ts";
import { invoke } from "./invoke.ts";
import { type ErrorBody, type Outcome, print } from "./output.ts";
import { commandIssues } from "./validate.ts";

export interface CliConfig {
  readonly name: string;
  readonly version: string;
  readonly commands: CommandTree;
}

export interface RunOptions {
  /** Text for a person instead of JSON, as when stdout is a terminal. Default false. */
  readonly isTTY?: boolean;
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** What stdout holds when the call succeeded in JSON mode; `null` when there is no data. */
  readonly data?: unknown;
  /** The Error Line's body when the call failed in JSON mode. */
  readonly error?: ErrorBody;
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
}

type Ended = Omit<RunResult, "stdout" | "stderr">;

export function createCli(config: CliConfig): Cli {
  const commands = compileTree(config.commands);
  const issues = commandIssues(commands);
  if (issues.length > 0) {
    throw new Error(["Invalid command definitions:", ...issues.map((i) => `  ${i}`)].join("\n"));
  }
  const byPath = new Map(commands.map((command) => [command.path.join(" "), command]));
  const compiledAt = (path: readonly string[]): Compiled | undefined => byPath.get(path.join(" "));
  const labelOf = (path: readonly string[]): string => [config.name, ...path].join(" ");

  async function call(
    argv: readonly string[],
    log: (message: string) => void,
  ): Promise<{ outcome: Outcome; command?: Compiled }> {
    let command: Compiled | undefined;
    let label = config.name;
    try {
      const { path, node, rest } = resolve(config.commands, argv, config.name);
      label = labelOf(path);
      command = compiledAt(path);
      if (!isCommand(node) || !command) {
        const available = Object.keys(node);
        throw frameworkError("UNKNOWN_COMMAND", `"${label}" needs a command.`, {
          hint: `Available: ${available.join(", ")}.`,
          details: { available },
        });
      }
      const { values } = parse(command, rest, label);
      return { outcome: await invoke(command, values, label, { log }), command };
    } catch (error) {
      const failure = classify(error, command?.errors ?? {}, label);
      return { outcome: { kind: "failed", failure }, ...(command ? { command } : {}) };
    }
  }

  async function execute(argv: readonly string[], io: Io, options: RunOptions): Promise<Ended> {
    const json =
      !options.isTTY || wantsJson(config.commands, argv, (path) => compiledAt(path)?.fields ?? []);
    let ended = false;
    // A task the command left running may still log; the framework's own line must stay last on stderr.
    const log = (message: string) => {
      if (!ended) io.err(message);
    };
    const { outcome, command } = await call(argv, log);
    ended = true;
    const { stdout, stderr, ...rest } = print(outcome, {
      json,
      render: command?.render,
      errors: command?.errors ?? {},
      label: command ? labelOf(command.path) : config.name,
    });
    stderr.forEach(io.err);
    stdout.forEach(io.out);
    return rest;
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const ended = await execute(
        argv,
        { out: (text) => out.push(text), err: (text) => err.push(text) },
        options,
      );
      return { ...ended, stdout: out.join("\n"), stderr: err.join("\n") };
    },

    async main(argv = process.argv.slice(2)) {
      const { exitCode } = await execute(
        argv,
        {
          out: (text) => process.stdout.write(`${text}\n`),
          err: (text) => process.stderr.write(`${text}\n`),
        },
        { isTTY: Boolean(process.stdout.isTTY) },
      );
      process.exitCode = exitCode;
    },
  };
}
