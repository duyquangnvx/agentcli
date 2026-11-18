import { homedir } from "node:os";
import { text } from "node:stream/consumers";
import { type CliInfo, readCliPackage } from "./cli-package.ts";
import { type AnyCommand, type CommandTree, isCommand } from "./command.ts";
import {
  type CommandPath,
  commandLineOf,
  commandPath,
  GROUP_LINE,
  type Parsed,
  resolve,
  wantsJson,
} from "./command-line.ts";
import { readDocs } from "./docs.ts";
import { type EnvSource, envFilePath } from "./env.ts";
import { checkFields } from "./fields.ts";
import { type CliMeta, commandHelp, describe, groupHelp, type PackageContents } from "./help.ts";
import { staleSkillsLine } from "./home.ts";
import type { Stdin } from "./input.ts";
import { invoke } from "./invoke.ts";
import {
  type ErrorBody,
  type Mode,
  type Next,
  type Output,
  type Result,
  toOutput,
  usageHint,
} from "./output.ts";
import { toJsonSchema } from "./schema.ts";
import { commandIssues } from "./validate.ts";

interface CliBase extends Omit<CliMeta, "version"> {
  readonly commands: CommandTree;
}

/** `packageDir` is the package root: `version` and the `agentcli` field come from its `package.json`. */
export type CliConfig = CliBase &
  (
    | { readonly version: string; readonly packageDir?: never }
    | { readonly packageDir: string; readonly version?: never }
  );

export interface RunOptions {
  /** Content for `--input -`. Leave unset when stdin is a terminal, so `--input -` fails instead of waiting. */
  readonly stdin?: Stdin;
  readonly env?: EnvSource;
  /** Human-readable output instead of JSON. Default false. */
  readonly isTTY?: boolean;
  /** A `.env` file a command that declares `env` also reads; the environment wins. Unset, no file is read. */
  readonly envFile?: string;
  /** What `ctx.fetch` sends through. Default the global `fetch`. */
  readonly fetch?: typeof fetch;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** What stdout holds, when a call succeeded in JSON mode; `null` when there is no data. */
  // biome-ignore lint/suspicious/noExplicitAny: loosely typed so tests can assert without narrowing.
  data?: any;
  /** The Error Line's body, when the call failed in JSON mode. */
  error?: ErrorBody;
  /** Where a List Command's JSON-mode result continues, when more items remain. */
  next?: Next;
  /** Set when a JSON-mode call was a dry run. */
  dryRun?: true;
}

export interface Cli {
  /** Run in-process without touching `process`. Use this in tests. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  /** Entry point for the bin file: reads `process.argv`, writes to stdio, sets the exit code. */
  main(argv?: readonly string[]): Promise<void>;
  /** The same description `--schema` prints. */
  schema(): unknown;
}

interface Io {
  out(text: string): void;
  err(text: string): void;
}

/** A Result with how to show it; the JSON mode is decided before the call is known. */
type Reply = { result: Result } & Omit<Mode, "json">;

function definitionError(sections: readonly (readonly [string, readonly string[]])[]): Error {
  const lines = sections
    .filter(([, issues]) => issues.length > 0)
    .flatMap(([heading, issues]) => [heading, ...issues.map((issue) => `  ${issue}`)]);
  return new Error(lines.join("\n"));
}

export function createCli(config: CliConfig): Cli {
  const declared =
    config.packageDir === undefined
      ? {
          info: {
            name: config.name,
            version: config.version,
            packageDir: null,
            skills: [],
            docs: null,
          } satisfies CliInfo,
          issues: [],
        }
      : readCliPackage(config.name, config.packageDir);
  const issues = commandIssues(config.commands);
  if (issues.length || declared.issues.length) {
    throw definitionError([
      ["Invalid command definitions:", issues],
      ["Invalid package.json:", declared.issues],
    ]);
  }
  const cli = declared.info;
  const meta: CliMeta = { name: cli.name, version: cli.version, description: config.description };

  const contents = (): PackageContents => ({
    docs: cli.docs === null ? null : readDocs(cli.docs),
    skills: cli.skills,
  });

  async function treeHelp(
    path: readonly string[],
    tree: CommandTree,
    options: RunOptions,
  ): Promise<string> {
    const stale = path.length ? "" : await staleSkillsLine(cli, options.env ?? {}, homedir());
    return groupHelp(meta, path, tree, options.envFile, contents().docs, stale);
  }

  async function reply(
    at: CommandPath,
    node: AnyCommand | CommandTree,
    { globals, values }: Parsed,
    io: Io,
    options: RunOptions,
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
      return { result: { kind: "done", data: describe(meta, path, node, contents) } };
    if (!isCommand(node))
      return {
        result: {
          kind: "text",
          text: await treeHelp(path, node, options),
        },
      };
    if (globals.help)
      return {
        result: {
          kind: "text",
          text: commandHelp(meta, path, node, options.envFile),
        },
      };
    // A dry run shows the changes, which have no schema to check against.
    if (globals.fields && node.output && !globals.dryRun) {
      checkFields(toJsonSchema(node.output, "output"), globals.fields, at.label);
    }

    const outcome = await invoke(
      {
        command: node,
        values,
        inputSpec: globals.input,
        at,
        dryRun: globals.dryRun,
        yes: globals.yes,
        carried: { json: globals.json, fields: globals.fields },
      },
      {
        log: io.err,
        env: options.env ?? {},
        envFile: options.envFile,
        fetch: options.fetch ?? fetch,
        stdin: options.stdin,
        cli,
      },
    );
    return { result: outcome, fields: globals.fields, render: node.render };
  }

  async function execute(
    argv: readonly string[],
    io: Io,
    options: RunOptions,
  ): Promise<Omit<Output, "stdout" | "stderr">> {
    const json = !options.isTTY || wantsJson(config.commands, argv);
    let hint = usageHint(meta.name);
    let output: Output;
    let callEnded = false;
    // A task the command left running may still log; the framework's own line must stay last on stderr.
    const callIo: Io = {
      ...io,
      err: (text) => {
        if (!callEnded) io.err(text);
      },
    };

    try {
      const { path, node, rest } = resolve(config.commands, argv);
      const at = commandPath(meta.name, path);
      const line = isCommand(node) ? commandLineOf(node) : undefined;
      hint = usageHint(at.label, line?.usage(at.prefix));
      const parsed = (line ?? GROUP_LINE).parse(rest, at.label);
      const { result, ...mode } = await reply(at, node, parsed, callIo, options);
      output = toOutput(result, { json, ...mode });
    } catch (error) {
      output = toOutput({ kind: "error", error, usageHint: hint }, { json });
    }

    callEnded = true;
    output.stderr.forEach(io.err);
    output.stdout.forEach(io.out);
    const { stdout: _stdout, stderr: _stderr, ...rest } = output;
    return rest;
  }

  return {
    async run(argv, options = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const result = await execute(
        argv,
        { out: (t) => out.push(t), err: (t) => err.push(t) },
        options,
      );
      return { ...result, stdout: out.join("\n"), stderr: err.join("\n") };
    },

    async main(argv = process.argv.slice(2)) {
      dropEpipe(process.stdout);
      dropEpipe(process.stderr);
      const { exitCode } = await execute(
        argv,
        {
          out: (t) => process.stdout.write(`${t}\n`),
          err: (t) => process.stderr.write(`${t}\n`),
        },
        {
          env: process.env,
          envFile: envFilePath(meta.name, process.env, homedir()),
          isTTY: Boolean(process.stdout.isTTY),
          stdin: process.stdin.isTTY ? undefined : () => text(process.stdin),
        },
      );
      process.exitCode = exitCode;
    },

    schema: () => describe(meta, [], config.commands, contents),
  };
}

// A reader that closes the pipe early, such as `| head`, has what it wanted; the call keeps its own exit code.
function dropEpipe(stream: NodeJS.WriteStream): void {
  stream.on("error", (error) => {
    if (!(error instanceof Error && "code" in error && error.code === "EPIPE")) throw error;
  });
}
