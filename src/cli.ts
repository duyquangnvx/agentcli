import { readFile } from "node:fs/promises";
import type { z } from "zod";
import { effectOf, isCommand, isRead, Truncated, type AnyCommand, type CommandTree, type ReadContext } from "./command.js";
import { CliError, ExitCode, UsageError, type ErrorBody, type SuccessExtras } from "./errors.js";
import { commandHelp, describe, exampleLine, groupHelp, type CliMeta } from "./help.js";
import { lint, type LintIssue } from "./lint.js";
import { fieldsOf, parseArgs, resolve, type FieldSpec } from "./parse.js";
import { project } from "./util.js";

export interface CliConfig extends CliMeta {
  commands: CommandTree;
}

export interface RunOptions {
  /** Content for `--input -`. Leave unset when stdin is a terminal, so `--input -` fails instead of waiting. */
  stdin?: string | (() => Promise<string>);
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

async function readInput(spec: string, options: RunOptions): Promise<Record<string, unknown>> {
  let text: string;
  if (spec === "-") {
    if (options.stdin === undefined) {
      throw new UsageError("STDIN_IS_TTY", "--input - needs piped stdin, but none is available.", {
        hint: "Pipe JSON into the command, pass it inline, or use --input @file.json.",
      });
    }
    text = typeof options.stdin === "function" ? await options.stdin() : options.stdin;
  } else if (spec.startsWith("@")) {
    text = await readFile(spec.slice(1), "utf8").catch(() => {
      throw new UsageError("INVALID_INPUT", `--input file not found: ${spec.slice(1)}`);
    });
  } else {
    text = spec;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UsageError("INVALID_JSON", "--input is not valid JSON.", {
      hint: "Pass a JSON object inline, @path/to/file.json, or - to read stdin.",
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UsageError("INVALID_INPUT", "--input must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function validateInput(command: AnyCommand, fields: FieldSpec[], raw: Record<string, unknown>): unknown {
  const known = new Set(fields.map((f) => f.key));
  const unknown = Object.keys(raw).filter((key) => !known.has(key));
  if (unknown.length) {
    throw new UsageError("UNKNOWN_FLAG", `Unknown input field(s): ${unknown.join(", ")}.`, {
      hint: `Valid fields: ${[...known].join(", ")}.`,
    });
  }
  const result = (command.input as z.ZodObject).safeParse(raw);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "");
    const field = fields.find((f) => f.key === key);
    const missing = issue.path.length === 1 && raw[key] === undefined;
    return {
      flag: field?.flag ?? key,
      path: issue.path.join("."),
      message: missing ? "required" : issue.message,
    };
  });
  throw new UsageError(
    "INVALID_INPUT",
    `Invalid input: ${issues.map((i) => `${i.flag}${i.path.includes(".") ? ` (${i.path})` : ""}: ${i.message}`).join("; ")}.`,
    { details: { issues } },
  );
}

function conform(schema: z.ZodType, value: unknown, message: string): unknown {
  const checked = schema.safeParse(value);
  if (checked.success) return checked.data;
  const first = checked.error.issues[0];
  throw new CliError("OUTPUT_INVALID", message, {
    hint: "This is a bug in the CLI, not in how it was called.",
    details: { path: first?.path.join("."), message: first?.message },
  });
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

      const raw = { ...(globals.input === undefined ? {} : await readInput(globals.input, options)), ...values };
      const input = validateInput(command, fields, raw);
      const effect = effectOf(command);
      if (globals.dryRun && effect === "read") {
        throw new UsageError("DRY_RUN_UNSUPPORTED", `"${label}" only reads, so it has no dry run.`, {
          hint: "Run it without --dry-run; it changes nothing.",
        });
      }
      if (effect === "destructive" && !globals.yes && !globals.dryRun) {
        throw new UsageError("CONFIRMATION_REQUIRED", `"${label}" is destructive and needs confirmation.`, {
          hint: "Re-run with --yes to proceed, or with --dry-run to see what would change.",
        });
      }

      const ctx: ReadContext<unknown> = {
        log: (message) => io.err(message),
        env: options.env ?? {},
        truncated: (data, next) => new Truncated(data, next),
      };
      let result: unknown;
      // Branch on the effect, not on which functions exist, so an untyped command declaring `write` with only `run` fails instead of writing during a dry run.
      if (isRead(command)) {
        result = await command.run(input, ctx);
      } else {
        const changes: unknown = await command.plan(input, ctx);
        if (globals.dryRun) {
          if (!json) io.err("dry run: nothing was changed");
          emit(globals.fields ? project(changes, globals.fields) : changes, undefined, { dryRun: true });
          return ExitCode.ok;
        }
        result = await command.apply(changes, ctx);
      }

      const extra: SuccessExtras = {};
      let data = result instanceof Truncated ? result.data : result;
      if (result instanceof Truncated) {
        conform(command.input, result.next, `"${label}" returned a next input that fails its input schema.`);
        // Validated above; rendered from the raw value so defaults the command left out stay out of the command line.
        const line = exampleLine(meta.name, path, command, result.next as Record<string, unknown>);
        extra.next = { input: result.next, command: line };
      }
      if (command.output) data = conform(command.output, data, `"${label}" returned data that fails its output schema.`);
      if (!json && extra.next) io.err(`more: ${extra.next.command}`);
      emit(
        globals.fields ? project(data, globals.fields) : data,
        command.render && !globals.fields ? () => command.render!(data) : undefined,
        extra,
      );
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
