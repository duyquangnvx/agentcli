import { argvOf, commandLine, spelledFlag, usage } from "./command-line.ts";
import { type Compiled, GLOBAL_FLAGS, type GlobalName } from "./compile.ts";
import { type ErrorCodes, ExitCode, FRAMEWORK_ERRORS } from "./errors.ts";
import { OUTPUT_CONTRACT } from "./output.ts";
import { type FieldSpec, type JsonSchema, kebab, toJsonSchema } from "./schema.ts";

export interface CliMeta {
  readonly name: string;
  readonly version: string;
}

function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join("\n");
}

const globalRow = (name: GlobalName): [string, string] => [
  `--${kebab(name)}${GLOBAL_FLAGS[name].takesValue ? " <value>" : ""}`,
  GLOBAL_FLAGS[name].description,
];

const ALL_GLOBALS = Object.keys(GLOBAL_FLAGS).filter((name): name is GlobalName =>
  Object.hasOwn(GLOBAL_FLAGS, name),
);

const section = (title: string, rows: readonly (readonly [string, string])[]): string =>
  rows.length ? `${title}:\n${table(rows)}` : "";

/** Help for the root or a group: the commands under `path`. */
export function groupHelp(
  cli: CliMeta & { readonly helpAlias: boolean },
  path: readonly string[],
  commands: readonly Compiled[],
): string {
  const rows = commands.map((command): [string, string] => [
    command.path.join(" "),
    command.description,
  ]);
  return [
    path.length ? "" : `${cli.name} ${cli.version}`,
    `Usage: ${[cli.name, ...path].join(" ")} <command> [flags]`,
    section("Commands", rows),
    section("Global flags", ALL_GLOBALS.map(globalRow)),
    `Run "${cli.name} <command> --help"${cli.helpAlias ? ` or "${cli.name} help <command>"` : ""} for a command's flags and examples.`,
    OUTPUT_CONTRACT,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function typeLabel(field: FieldSpec): string {
  if (field.kind === "boolean") return "";
  const scalar = field.enum?.join("|") ?? (field.kind === "array" ? field.itemKind : field.kind);
  return field.kind === "array" ? ` <${scalar}>...` : ` <${scalar}>`;
}

function presence(field: FieldSpec): string {
  if (field.required) return "required";
  if (field.default !== undefined) return `default: ${JSON.stringify(field.default)}`;
  return "optional";
}

function flagRow(field: FieldSpec, positionals: readonly string[]): [string, string] {
  const at = positionals.indexOf(field.key);
  const notes = [presence(field), ...(at === -1 ? [] : [`positional ${at + 1}`])];
  return [
    `${spelledFlag(field)}${typeLabel(field)}`,
    `${field.description ?? ""} (${notes.join(", ")})`.trim(),
  ];
}

/** The hint a usage failure gets when it carries none: how to call the command and where its help is. */
export function usageHint(cli: CliMeta, path: readonly string[], command?: Compiled): string {
  const label = [cli.name, ...path].join(" ");
  return command
    ? `Usage: ${usage(cli.name, command)}. Run "${label} --help" for flags and examples.`
    : `Run "${label} --help" for usage.`;
}

export function commandHelp(cli: CliMeta, command: Compiled): string {
  const examples = command.examples.map(
    (example) =>
      `${example.description ? `  # ${example.description}\n` : ""}  ${commandLine(cli.name, command, example.input)}`,
  );
  return [
    `Usage: ${usage(cli.name, command)}`,
    command.description,
    section(
      "Flags",
      command.fields.map((field) => flagRow(field, command.positionals)),
    ),
    section(
      "Errors",
      Object.entries(command.errors).map(([code, { exit, description }]): [string, string] => [
        code,
        `${ExitCode[exit]}  ${description}`,
      ]),
    ),
    `Examples:\n${examples.join("\n")}`,
    section("Also", command.globals.filter((name) => name !== "help").map(globalRow)),
    `Run "${cli.name} --help" for the output format and exit codes.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface PublishedExample {
  readonly line: string;
  readonly argv: readonly string[];
}

type PublishedErrors = Readonly<Record<string, { exitCode: number; description: string }>>;

export interface CommandDescription {
  readonly command: string;
  readonly description: string;
  readonly usage: string;
  readonly effect: Compiled["effect"];
  readonly positionals?: readonly string[];
  readonly input: JsonSchema;
  readonly output?: JsonSchema;
  readonly errors?: PublishedErrors;
  readonly examples: readonly PublishedExample[];
}

export interface CliDescription extends CliMeta {
  readonly globalFlags: Readonly<Record<string, string>>;
  readonly errors: PublishedErrors;
  readonly commands: readonly CommandDescription[];
}

const publishErrors = (errors: ErrorCodes): PublishedErrors =>
  Object.fromEntries(
    Object.entries(errors).map(([code, { exit, description }]) => [
      code,
      { exitCode: ExitCode[exit], description },
    ]),
  );

/** What `<command> --schema` prints: the same Compiled command help reads, for a machine. */
export function describeCommand(cli: CliMeta, command: Compiled): CommandDescription {
  return {
    command: command.path.join(" "),
    description: command.description,
    usage: usage(cli.name, command),
    effect: command.effect,
    ...(command.positionals.length ? { positionals: command.positionals } : {}),
    input: toJsonSchema(command.input, "input"),
    ...(command.output ? { output: toJsonSchema(command.output, "output") } : {}),
    ...(Object.keys(command.errors).length ? { errors: publishErrors(command.errors) } : {}),
    examples: command.examples.map((example) => ({
      line: commandLine(cli.name, command, example.input),
      argv: argvOf(command, example.input),
    })),
  };
}

/** What `--schema` prints for the root or a group: the commands under it and the framework's own codes. */
export function describeGroup(cli: CliMeta, commands: readonly Compiled[]): CliDescription {
  return {
    name: cli.name,
    version: cli.version,
    globalFlags: Object.fromEntries(
      Object.entries(GLOBAL_FLAGS).map(([name, flag]) => [`--${kebab(name)}`, flag.description]),
    ),
    errors: publishErrors(FRAMEWORK_ERRORS),
    commands: commands.map((command) => describeCommand(cli, command)),
  };
}
