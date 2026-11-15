import {
  type AnyCommand,
  type CommandTree,
  type Effect,
  effectOf,
  flatten,
  isCommand,
} from "./command.js";
import {
  commandLineOf,
  commandPath,
  GLOBAL_FLAGS,
  type GlobalName,
  isGlobalName,
} from "./command-line.js";
import { OUTPUT_CONTRACT } from "./output.js";
import { type FieldSpec, type JsonSchema, toJsonSchema } from "./schema.js";
import { kebab } from "./util.js";

export interface CliMeta {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  /** Environment variables the CLI reads, by name, with what each one does. */
  readonly env?: Readonly<Record<string, string>>;
}

function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows
    .map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd())
    .join("\n");
}

function globalRow(name: GlobalName): [string, string] {
  const flag = GLOBAL_FLAGS[name];
  return [
    `--${kebab(name)}${flag.takesValue ? " <value>" : ""}`,
    flag.description,
  ];
}

function typeLabel(field: FieldSpec): string {
  const scalar = field.enum
    ? field.enum.join("|")
    : field.kind === "array"
      ? field.itemKind
      : field.kind;
  if (field.kind === "boolean") return "";
  return field.kind === "array" ? ` <${scalar}>...` : ` <${scalar}>`;
}

const alsoFlags = (effect: Effect): GlobalName[] =>
  effect === "read"
    ? ["input", "fields", "schema"]
    : ["input", "fields", "schema", "dryRun"];

export function commandHelp(
  meta: CliMeta,
  path: readonly string[],
  command: AnyCommand,
): string {
  const line = commandLineOf(command);
  const { fields, positionals } = line;
  const { prefix } = commandPath(meta.name, path);
  const effect = effectOf(command);
  const flags = fields.map((field): [string, string] => {
    const notes = [
      field.required
        ? "required"
        : field.default !== undefined
          ? `default: ${JSON.stringify(field.default)}`
          : "optional",
      positionals.includes(field.key)
        ? `positional ${positionals.indexOf(field.key) + 1}`
        : "",
    ].filter(Boolean);
    return [
      `${field.flag}${typeLabel(field)}`,
      `${field.description ?? ""} (${notes.join(", ")})`.trim(),
    ];
  });
  const examples = command.examples.map(
    (ex) =>
      `${ex.description ? `  # ${ex.description}\n` : ""}  ${line.show(prefix, ex.input)}`,
  );
  return [
    `Usage: ${line.usage(prefix)}`,
    command.description +
      (effect === "destructive" ? "\nDestructive: requires --yes." : ""),
    flags.length ? `Flags:\n${table(flags)}` : "",
    `Examples:\n${examples.join("\n")}`,
    `Also:
${table(alsoFlags(effect).map(globalRow))}`,
    `Run "${meta.name} --help" for the output format and exit codes.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function groupHelp(
  meta: CliMeta,
  path: readonly string[],
  tree: CommandTree,
): string {
  const commands = flatten(tree, path).map(
    ({ path: p, command }): [string, string] => [
      p.join(" "),
      command.description +
        (effectOf(command) === "destructive" ? " (destructive)" : ""),
    ],
  );
  const globals = Object.keys(GLOBAL_FLAGS).filter(isGlobalName).map(globalRow);
  return [
    path.length
      ? ""
      : `${meta.name} ${meta.version}${meta.description ? ` — ${meta.description}` : ""}`,
    `Usage: ${commandPath(meta.name, path).label} <command> [flags]`,
    `Commands:\n${table(commands)}`,
    `Global flags:\n${table(globals)}`,
    !path.length && meta.env
      ? `Environment:\n${table(Object.entries(meta.env))}`
      : "",
    `Run "${meta.name} <command> --help" for a command's flags and examples.`,
    OUTPUT_CONTRACT,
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
  examples: string[];
}

export interface CliDescription extends CliMeta {
  globalFlags: Record<string, string>;
  commands: CommandDescription[];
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
    input: toJsonSchema(command.input, "input"),
    ...(command.output && { output: toJsonSchema(command.output, "output") }),
    examples: command.examples.map((ex) => line.show(prefix, ex.input)),
  };
}

/** Machine-readable description of a command or a whole subtree. */
export function describe(
  meta: CliMeta,
  path: readonly string[],
  node: AnyCommand | CommandTree,
): CommandDescription | CliDescription {
  if (isCommand(node)) return describeCommand(meta, path, node);
  return {
    name: meta.name,
    version: meta.version,
    ...(meta.description && { description: meta.description }),
    ...(meta.env && { env: meta.env }),
    globalFlags: Object.fromEntries(
      Object.entries(GLOBAL_FLAGS).map(([k, v]) => [
        `--${kebab(k)}`,
        v.description,
      ]),
    ),
    commands: flatten(node, path).map((entry) =>
      describeCommand(meta, entry.path, entry.command),
    ),
  };
}
