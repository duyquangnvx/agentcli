import { isCommand, type CommandTree } from "./command.js";
import { ExitCode, type ErrorBody } from "./errors.js";
import { commandHelp, describe, groupHelp, type CliMeta } from "./help.js";
import { readInput, validateInput, type Stdin } from "./input.js";
import { invoke } from "./invoke.js";
import { lint, type LintIssue } from "./lint.js";
import { commandLineOf, GROUP_LINE, resolve, wantsJson } from "./command-line.js";
import { write, type Envelope, type Mode, type Result, type SuccessExtras } from "./output.js";

export interface CliConfig extends CliMeta {
  commands: CommandTree;
}

export interface RunOptions {
  /** Content for `--input -`. Leave unset when stdin is a terminal, so `--input -` fails instead of waiting. */
  stdin?: Stdin;
  env?: Record<string, string | undefined>;
  /** Human-readable output instead of the JSON envelope. Default false. */
  isTTY?: boolean;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** The parsed envelope, when stdout is one. Loosely typed so tests can assert without narrowing. */
  envelope?: { ok: boolean; data?: any; error?: ErrorBody } & SuccessExtras;
}

export interface Cli {
  /** Run in-process without touching `process`. Use this in tests. */
  run(argv: string[], options?: RunOptions): Promise<RunResult>;
  /** Entry point for the bin file: reads `process.argv`, writes to stdio, sets the exit code. */
  main(argv?: string[]): Promise<void>;
  lint(): LintIssue[];
  /** The same description `--schema` prints. */
  schema(): unknown;
}

interface Io {
  out(text: string): void;
  err(text: string): void;
}

export function createCli(config: CliConfig): Cli {
  const { commands: _commands, ...meta } = config;

  async function execute(argv: string[], io: Io, options: RunOptions): Promise<{ exitCode: number; envelope?: Envelope }> {
    const json = !options.isTTY || wantsJson(argv);
    let label = meta.name;
    let result: Result;
    let mode: Mode = { json };

    try {
      const { path, node, rest } = resolve(config.commands, argv);
      label = [meta.name, ...path].join(" ");
      const command = isCommand(node) ? node : undefined;
      const { globals, values } = (command ? commandLineOf(command) : GROUP_LINE).parse(rest, label);
      const text = (help: string) => (io.out(help), { exitCode: ExitCode.ok });

      if (globals.version) {
        result = { kind: "done", data: { name: meta.name, version: meta.version } };
        mode = { json, render: () => meta.version };
      } else if (globals.schema) {
        result = { kind: "done", data: describe(meta, path, node) };
      } else if (!command) {
        return text(groupHelp(meta, path, node as CommandTree));
      } else if (globals.help) {
        return text(commandHelp(meta, path, command));
      } else {
        const raw = { ...(globals.input === undefined ? {} : await readInput(globals.input, options.stdin)), ...values };
        result = await invoke(
          { command, input: validateInput(command, raw), prefix: [meta.name, ...path], dryRun: globals.dryRun, yes: globals.yes },
          { log: (message) => io.err(message), env: options.env ?? {} },
        );
        mode = { json, fields: globals.fields, render: command.render };
      }
    } catch (error) {
      result = { kind: "error", error, label };
    }

    const written = write(result, mode);
    written.stderr.forEach(io.err);
    written.stdout.forEach(io.out);
    return { exitCode: written.exitCode, envelope: written.envelope };
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const { exitCode, envelope } = await execute(argv, { out: (t) => out.push(t), err: (t) => err.push(t) }, options);
      return { exitCode, stdout: out.join("\n"), stderr: err.join("\n"), envelope };
    },

    async main(argv = process.argv.slice(2)) {
      ({ exitCode: process.exitCode } = await execute(
        argv,
        { out: (t) => process.stdout.write(`${t}\n`), err: (t) => process.stderr.write(`${t}\n`) },
        {
          env: process.env,
          isTTY: Boolean(process.stdout.isTTY),
          stdin: process.stdin.isTTY
            ? undefined
            : async () => {
                const chunks: Buffer[] = [];
                for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
                return Buffer.concat(chunks).toString("utf8");
              },
        },
      ));
    },

    lint: () => lint(config.commands),
    schema: () => describe(meta, [], config.commands),
  };
}
