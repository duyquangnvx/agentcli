import { isCommand, type CommandTree } from "./command.js";
import { CliError, ExitCode, type ErrorBody, type SuccessExtras } from "./errors.js";
import { commandHelp, describe, exampleLine, groupHelp, type CliMeta } from "./help.js";
import { readInput, validateInput, type Stdin } from "./input.js";
import { invoke } from "./invoke.js";
import { lint, type LintIssue } from "./lint.js";
import { fieldsOf, parseArgs, resolve } from "./parse.js";
import { project } from "./util.js";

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


function toBody(error: unknown): { body: ErrorBody; exitCode: number } {
  const known = error instanceof CliError ? error : new CliError("INTERNAL", error instanceof Error ? error.message : String(error));
  return { body: known.toBody(), exitCode: known.exitCode };
}

export function createCli(config: CliConfig): Cli {
  const { commands: _commands, ...meta } = config;

  async function execute(argv: string[], io: Io, options: RunOptions): Promise<number> {
    let json = !options.isTTY || argv.includes("--json");
    let label = meta.name;
    const emit = (data: unknown, text?: () => string, extra: SuccessExtras = {}) =>
      io.out(
        json ? JSON.stringify({ ok: true, ...extra, data: data ?? null }) : (text?.() ?? JSON.stringify(data, null, 2)),
      );

    try {
      const { path, node, rest } = resolve(config.commands, argv);
      label = [meta.name, ...path].join(" ");
      const command = isCommand(node) ? node : undefined;
      const fields = command ? fieldsOf(command) : [];
      const { globals, values } = parseArgs(rest, fields, command?.positionals ?? [], label);
      json ||= globals.json;

      if (globals.version) return emit({ name: meta.name, version: meta.version }, () => meta.version), ExitCode.ok;
      if (globals.schema) return emit(describe(meta, path, node)), ExitCode.ok;
      if (!command) return io.out(groupHelp(meta, path, node as CommandTree)), ExitCode.ok;
      if (globals.help) return io.out(commandHelp(meta, path, command)), ExitCode.ok;

      const raw = { ...(globals.input === undefined ? {} : await readInput(globals.input, options.stdin)), ...values };
      const outcome = await invoke(
        {
          command,
          input: validateInput(command, fields, raw),
          label,
          dryRun: globals.dryRun,
          yes: globals.yes,
          commandLine: (input) => exampleLine(meta.name, path, command, input),
        },
        { log: (message) => io.err(message), env: options.env ?? {} },
      );
      const keep = (value: unknown) => (globals.fields ? project(value, globals.fields) : value);

      if (outcome.kind === "dryRun") {
        if (!json) io.err("dry run: nothing was changed");
        emit(keep(outcome.changes), undefined, { dryRun: true });
        return ExitCode.ok;
      }
      const { data, next } = outcome;
      if (!json && next) io.err(`more: ${next.command}`);
      emit(keep(data), command.render && !globals.fields ? () => command.render!(data) : undefined, next && { next });
      return ExitCode.ok;
    } catch (error) {
      const { body, exitCode } = toBody(error);
      if (exitCode === ExitCode.usage && !body.hint) body.hint = `Run "${label} --help" for usage.`;
      if (json) io.out(JSON.stringify({ ok: false, error: body }));
      else io.err(`error [${body.code}]: ${body.message}${body.hint ? `\n  hint: ${body.hint}` : ""}`);
      return exitCode;
    }
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const exitCode = await execute(argv, { out: (t) => out.push(t), err: (t) => err.push(t) }, options);
      const stdout = out.join("\n");
      let envelope: RunResult["envelope"];
      try {
        const parsed = JSON.parse(stdout);
        if (parsed && typeof parsed.ok === "boolean") envelope = parsed;
      } catch {
        // help text or human output
      }
      return { exitCode, stdout, stderr: err.join("\n"), envelope };
    },

    async main(argv = process.argv.slice(2)) {
      process.exitCode = await execute(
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
    },

    lint: () => lint(config.commands),
    schema: () => describe(meta, [], config.commands),
  };
}
