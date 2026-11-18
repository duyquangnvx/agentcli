import type { Skill } from "./cli-package.ts";
import {
  type AnyCommand,
  type CommandTree,
  type Effect,
  effectOf,
  flatten,
  inputOf,
  isCommand,
} from "./command.ts";
import {
  commandLineOf,
  commandPath,
  GLOBAL_FLAGS,
  type GlobalName,
  HELP_COMMAND,
  hasHelpAlias,
  isGlobalName,
} from "./command-line.ts";
import type { Docs } from "./docs.ts";
import { envFields } from "./env.ts";
import { type ErrorCodeDef, ExitCode, FRAMEWORK_ERRORS } from "./errors.ts";
import { OUTPUT_CONTRACT } from "./output.ts";
import { type FieldSpec, type JsonSchema, kebab, toJsonSchema } from "./schema.ts";

export interface CliMeta {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
}

function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join("\n");
}

function globalRow(name: GlobalName): [string, string] {
  const flag = GLOBAL_FLAGS[name];
  return [`--${kebab(name)}${flag.takesValue ? " <value>" : ""}`, flag.description];
}

function typeLabel(field: FieldSpec): string {
  if (field.kind === "boolean") return "";
  const kind = field.kind === "array" ? field.itemKind : field.kind;
  const scalar = field.enum ? field.enum.join("|") : kind;
  return field.kind === "array" ? ` <${scalar}>...` : ` <${scalar}>`;
}

function presence(field: FieldSpec): string {
  if (field.required) return "required";
  if (field.default !== undefined) return `default: ${JSON.stringify(field.default)}`;
  return "optional";
}

function envSection(
  rows: readonly (readonly [string, string | undefined, string])[],
  envFile: string | undefined,
): string {
  if (!rows.length) return "";
  const lines = rows.map(([name, description, note]): [string, string] => [
    name,
    `${description ?? ""} (${note})`.trim(),
  ]);
  const file = envFile ? `\n  Also read from ${envFile}; the environment wins.` : "";
  return `Environment:\n${table(lines)}${file}`;
}

const commandEnv = (command: AnyCommand, envFile?: string): string =>
  envSection(
    envFields(command).map((v) => [v.key, v.description, presence(v)] as const),
    envFile,
  );

function treeEnv(path: readonly string[], tree: CommandTree, envFile: string | undefined): string {
  const byName = new Map<string, { description?: string; required: string[]; read: string[] }>();
  for (const entry of flatten(tree, path)) {
    const commandName = entry.path.join(" ");
    for (const variable of envFields(entry.command)) {
      const known = byName.get(variable.key) ?? {
        description: variable.description,
        required: [],
        read: [],
      };
      const role = variable.required ? "required" : "read";
      byName.set(variable.key, {
        ...known,
        [role]: [...known[role], commandName],
      });
    }
  }
  return envSection(
    [...byName].map(([name, { description, required, read }]) => {
      const users = [
        required.length ? `required by ${required.join(", ")}` : "",
        read.length ? `read by ${read.join(", ")}` : "",
      ].filter(Boolean);
      return [name, description, users.join("; ")] as const;
    }),
    envFile,
  );
}

function errorsSection(command: AnyCommand): string {
  const rows = Object.entries(command.errors ?? {}).map(
    ([code, { exit, description }]): [string, string] => [
      code,
      `${ExitCode[exit]}  ${description}`,
    ],
  );
  return rows.length ? `Errors:\n${table(rows)}` : "";
}

const alsoFlags = (effect: Effect): GlobalName[] =>
  effect === "read" ? ["input", "fields", "schema"] : ["input", "fields", "schema", "dryRun"];

export function commandHelp(
  meta: CliMeta,
  path: readonly string[],
  command: AnyCommand,
  envFile?: string,
): string {
  const line = commandLineOf(command);
  const { fields, positionals } = line;
  const { prefix } = commandPath(meta.name, path);
  const effect = effectOf(command);
  const flags = fields.map((field): [string, string] => {
    const notes = [
      presence(field),
      positionals.includes(field.key) ? `positional ${positionals.indexOf(field.key) + 1}` : "",
    ].filter(Boolean);
    return [
      `${field.flag}${typeLabel(field)}`,
      `${field.description ?? ""} (${notes.join(", ")})`.trim(),
    ];
  });
  const examples = command.examples.map(
    (ex) => `${ex.description ? `  # ${ex.description}\n` : ""}  ${line.show(prefix, ex.input)}`,
  );
  return [
    `Usage: ${line.usage(prefix)}`,
    command.description + (effect === "destructive" ? "\nDestructive: requires --yes." : ""),
    flags.length ? `Flags:\n${table(flags)}` : "",
    commandEnv(command, envFile),
    errorsSection(command),
    `Examples:\n${examples.join("\n")}`,
    `Also:
${table(alsoFlags(effect).map(globalRow))}`,
    `Run "${meta.name} --help" for the output format and exit codes.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function docsSection(docs: Docs | null): string {
  if (!docs) return "";
  const rows = docs.files.map((file): [string, string] => [file.path, file.title ?? ""]);
  return [`Docs: ${docs.path}`, ...(rows.length ? [table(rows)] : [])].join("\n");
}

export function groupHelp(
  meta: CliMeta,
  path: readonly string[],
  tree: CommandTree,
  envFile: string | undefined,
  docs: Docs | null,
  staleSkills = "",
): string {
  const commands = flatten(tree, path).map(({ path: p, command }): [string, string] => [
    p.join(" "),
    command.description + (effectOf(command) === "destructive" ? " (destructive)" : ""),
  ]);
  const globals = Object.keys(GLOBAL_FLAGS).filter(isGlobalName).map(globalRow);
  const alias =
    path.length === 0 && hasHelpAlias(tree) ? ` or "${meta.name} ${HELP_COMMAND} <command>"` : "";
  return [
    path.length
      ? ""
      : `${meta.name} ${meta.version}${meta.description ? ` — ${meta.description}` : ""}`,
    path.length ? "" : staleSkills,
    `Usage: ${commandPath(meta.name, path).label} <command> [flags]`,
    `Commands:\n${table(commands)}`,
    `Global flags:\n${table(globals)}`,
    treeEnv(path, tree, envFile),
    `Run "${meta.name} <command> --help"${alias} for a command's flags and examples.`,
    OUTPUT_CONTRACT,
    path.length ? "" : docsSection(docs),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export interface CommandDescription {
  command: string;
  description: string;
  usage: string;
  effect: Effect;
  positionals?: string[];
  input: JsonSchema;
  output?: JsonSchema;
  env?: JsonSchema;
  errors?: PublishedErrors;
  list?: { limit: number };
  examples: PublishedExample[];
}

interface PublishedExample {
  line: string;
  argv: string[];
}

type PublishedErrors = Record<string, { exitCode: number; description: string }>;

const publishErrors = (errors: Readonly<Record<string, ErrorCodeDef>>): PublishedErrors =>
  Object.fromEntries(
    Object.entries(errors).map(([code, { exit, description }]) => [
      code,
      { exitCode: ExitCode[exit], description },
    ]),
  );

export interface CliDescription extends CliMeta {
  globalFlags: Record<string, string>;
  errors: PublishedErrors;
  commands: CommandDescription[];
  docs?: Docs;
  skills?: readonly Skill[];
}

/** What the root `--help` and `--schema` say about the package beside its commands. */
export interface PackageContents {
  readonly docs: Docs | null;
  readonly skills: readonly Skill[];
}

function describeCommand(
  meta: CliMeta,
  path: readonly string[],
  command: AnyCommand,
): CommandDescription {
  const line = commandLineOf(command);
  const { prefix } = commandPath(meta.name, path);
  return {
    command: path.join(" "),
    description: command.description,
    usage: line.usage(prefix),
    effect: effectOf(command),
    ...(command.positionals?.length && { positionals: command.positionals }),
    input: toJsonSchema(inputOf(command), "input"),
    ...(command.output && { output: toJsonSchema(command.output, "output") }),
    ...(command.env && { env: toJsonSchema(command.env, "input") }),
    ...(command.errors && { errors: publishErrors(command.errors) }),
    ...(command.list && { list: { limit: command.list.limit } }),
    examples: command.examples.map((ex) => ({
      line: line.show(prefix, ex.input),
      argv: [...path, ...line.render(ex.input)],
    })),
  };
}

function rootContents({ docs, skills }: PackageContents): Pick<CliDescription, "docs" | "skills"> {
  return { ...(docs && { docs }), skills };
}

/** Machine-readable description of a command or a whole subtree. */
export function describe(
  meta: CliMeta,
  path: readonly string[],
  node: AnyCommand | CommandTree,
  contents: () => PackageContents,
): CommandDescription | CliDescription {
  if (isCommand(node)) return describeCommand(meta, path, node);
  return {
    name: meta.name,
    version: meta.version,
    ...(meta.description && { description: meta.description }),
    globalFlags: Object.fromEntries(
      Object.entries(GLOBAL_FLAGS).map(([k, v]) => [`--${kebab(k)}`, v.description]),
    ),
    errors: publishErrors(FRAMEWORK_ERRORS),
    commands: flatten(node, path).map((entry) => describeCommand(meta, entry.path, entry.command)),
    ...(path.length === 0 && rootContents(contents())),
  };
}
