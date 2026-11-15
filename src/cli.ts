import {
  type AnyCommand,
  type CommandTree,
  type Context,
  isCommand,
} from "./command.js";
import {
  type CommandPath,
  commandLineOf,
  commandPath,
  GROUP_LINE,
  type Parsed,
  resolve,
  wantsJson,
} from "./command-line.js";
import { checkFields } from "./fields.js";
import { type CliMeta, commandHelp, describe, groupHelp } from "./help.js";
import { collectInput, type Stdin } from "./input.js";
import { invoke } from "./invoke.js";
import {
  type Envelope,
  type ErrorBody,
  type Mode,
  type Output,
  type Result,
  type SuccessExtras,
  toOutput,
  usageHint,
} from "./output.js";
import { toJsonSchema } from "./schema.js";
import { validateCommands } from "./validate.js";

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
  /** The parsed envelope, when stdout is one. */
  // biome-ignore lint/suspicious/noExplicitAny: loosely typed so tests can assert without narrowing.
  envelope?: { ok: boolean; data?: any; error?: ErrorBody } & SuccessExtras;
}

export interface Cli {
  /** Run in-process without touching `process`. Use this in tests. */
  run(argv: string[], options?: RunOptions): Promise<RunResult>;
  /** Entry point for the bin file: reads `process.argv`, writes to stdio, sets the exit code. */
  main(argv?: string[]): Promise<void>;
  /** The same description `--schema` prints. */
  schema(): unknown;
}

interface Io {
  out(text: string): void;
  err(text: string): void;
}

/** A Result with how to show it; the JSON mode is decided before the call is known. */
type Reply = { result: Result } & Omit<Mode, "json">;

export function createCli(config: CliConfig): Cli {
  validateCommands(config.commands);
  const { commands: _commands, ...meta } = config;

  async function reply(
    at: CommandPath,
    node: AnyCommand | CommandTree,
    { globals, values }: Parsed,
    ctx: Context,
    stdin: Stdin,
  ): Promise<Reply> {
    const { path } = at;
    if (globals.version) {
      return {
        result: {
          kind: "done",
          data: { name: meta.name, version: meta.version },
        },
        render: () => meta.version,
      };
    }
    if (globals.schema)
      return { result: { kind: "done", data: describe(meta, path, node) } };
    if (!isCommand(node))
      return { result: { kind: "text", text: groupHelp(meta, path, node) } };
    if (globals.help)
      return { result: { kind: "text", text: commandHelp(meta, path, node) } };
    // A dry run shows the changes, which have no schema to check against.
    if (globals.fields && node.output && !globals.dryRun) {
      checkFields(
        toJsonSchema(node.output, "output"),
        globals.fields,
        at.label,
      );
    }

    const outcome = await invoke(
      {
        command: node,
        input: await collectInput(node, globals.input, values, stdin),
        at,
        dryRun: globals.dryRun,
        yes: globals.yes,
      },
      ctx,
    );
    return { result: outcome, fields: globals.fields, render: node.render };
  }

  async function execute(
    argv: string[],
    io: Io,
    options: RunOptions,
  ): Promise<{ exitCode: number; envelope?: Envelope }> {
    const json = !options.isTTY || wantsJson(config.commands, argv);
    let hint = usageHint(meta.name);
    let output: Output;

    try {
      const { path, node, rest } = resolve(config.commands, argv);
      const at = commandPath(meta.name, path);
      const line = isCommand(node) ? commandLineOf(node) : undefined;
      hint = usageHint(at.label, line?.usage(at.prefix));
      const parsed = (line ?? GROUP_LINE).parse(rest, at.label);
      const ctx: Context = {
        log: (message) => io.err(message),
        env: options.env ?? {},
      };
      const { result, ...mode } = await reply(
        at,
        node,
        parsed,
        ctx,
        options.stdin,
      );
      output = toOutput(result, { json, ...mode });
    } catch (error) {
      output = toOutput({ kind: "error", error, usageHint: hint }, { json });
    }

    output.stderr.forEach(io.err);
    output.stdout.forEach(io.out);
    return { exitCode: output.exitCode, envelope: output.envelope };
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const { exitCode, envelope } = await execute(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t) },
        options,
      );
      return {
        exitCode,
        stdout: out.join("\n"),
        stderr: err.join("\n"),
        envelope,
      };
    },

    async main(argv = process.argv.slice(2)) {
      const { exitCode } = await execute(
        argv,
        {
          out: (t) => process.stdout.write(`${t}\n`),
          err: (t) => process.stderr.write(`${t}\n`),
        },
        {
          env: process.env,
          isTTY: Boolean(process.stdout.isTTY),
          stdin: process.stdin.isTTY
            ? undefined
            : async () => {
                const chunks: Buffer[] = [];
                for await (const chunk of process.stdin)
                  chunks.push(chunk as Buffer);
                return Buffer.concat(chunks).toString("utf8");
              },
        },
      );
      process.exitCode = exitCode;
    },

    schema: () => describe(meta, [], config.commands),
  };
}
