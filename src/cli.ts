import { isCommand, type AnyCommand, type CommandTree } from "./command.js";
import { commandLineOf, GROUP_LINE, resolve, wantsJson, type Parsed } from "./command-line.js";
import { commandHelp, describe, groupHelp, type CliMeta } from "./help.js";
import { collectInput, type Stdin } from "./input.js";
import { invoke } from "./invoke.js";
import { lint, type LintIssue } from "./lint.js";
import { toOutput, type Envelope, type ErrorBody, type Mode, type Output, type Result, type SuccessExtras } from "./output.js";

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

type Answer = { result: Result } & Omit<Mode, "json">;

export function createCli(config: CliConfig): Cli {
  const { commands: _commands, ...meta } = config;

  async function answer(
    path: readonly string[],
    node: AnyCommand | CommandTree,
    { globals, values }: Parsed,
    io: Io,
    options: RunOptions,
  ): Promise<Answer> {
    if (globals.version) {
      return { result: { kind: "done", data: { name: meta.name, version: meta.version } }, render: () => meta.version };
    }
    if (globals.schema) return { result: { kind: "done", data: describe(meta, path, node) } };
    if (!isCommand(node)) return { result: { kind: "text", text: groupHelp(meta, path, node) } };
    if (globals.help) return { result: { kind: "text", text: commandHelp(meta, path, node) } };

    const outcome = await invoke(
      {
        command: node,
        input: await collectInput(node, globals.input, values, options.stdin),
        prefix: [meta.name, ...path],
        dryRun: globals.dryRun,
        yes: globals.yes,
      },
      { log: (message) => io.err(message), env: options.env ?? {} },
    );
    return { result: outcome, fields: globals.fields, render: node.render };
  }

  async function execute(argv: string[], io: Io, options: RunOptions): Promise<{ exitCode: number; envelope?: Envelope }> {
    const json = !options.isTTY || wantsJson(config.commands, argv);
    let label = meta.name;
    let output: Output;

    try {
      const { path, node, rest } = resolve(config.commands, argv);
      label = [meta.name, ...path].join(" ");
      const parsed = (isCommand(node) ? commandLineOf(node) : GROUP_LINE).parse(rest, label);
      const { result, ...mode } = await answer(path, node, parsed, io, options);
      output = toOutput(result, { json, ...mode });
    } catch (error) {
      output = toOutput({ kind: "error", error, label }, { json });
    }

    output.stderr.forEach(io.err);
    output.stdout.forEach(io.out);
    return { exitCode: output.exitCode, envelope: output.envelope };
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const { exitCode, envelope } = await execute(argv, { out: (t) => out.push(t), err: (t) => err.push(t) }, options);
      return { exitCode, stdout: out.join("\n"), stderr: err.join("\n"), envelope };
    },

    async main(argv = process.argv.slice(2)) {
      const { exitCode } = await execute(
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
      );
      process.exitCode = exitCode;
    },

    lint: () => lint(config.commands),
    schema: () => describe(meta, [], config.commands),
  };
}
