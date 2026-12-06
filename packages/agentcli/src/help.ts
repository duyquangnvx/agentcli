import { z } from "zod";

import { confirmForm, type InputField } from "./called-input.ts";
import { exampleCall, spelledFlag, usage } from "./command-line.ts";
import type { Compiled, Effect } from "./compile.ts";
import type { CompiledEnv } from "./env.ts";
import { type ErrorCodes, ExitCode, FRAMEWORK_ERRORS } from "./errors.ts";
import { severalPairs, severalValues } from "./field-words.ts";
import { GLOBAL_FLAGS, type GlobalName } from "./global-flags.ts";
import type { RequirementFields } from "./internal/requirement-fields.ts";
import { OUTPUT_CONTRACT } from "./output.ts";
import type { Docs } from "./package.ts";
import { type FieldSpec, isSchema, type JsonSchema, kebab, toJsonSchema } from "./schema.ts";

export interface CliMeta {
  readonly name: string;
  readonly version: string;
}

/** What a group's help and `--schema` say besides its commands. */
export interface GroupMeta extends CliMeta {
  readonly description: string | undefined;
  readonly docs: Docs | null;
}

/** What help says besides the commands: where the env file is read from, when it is. */
export interface HelpMeta extends CliMeta {
  readonly envFile: string | undefined;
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

function docsSection(docs: Docs | null): string {
  if (!docs) return "";
  const rows = docs.files.map((file): [string, string] => [file.path, file.title ?? ""]);
  return [`Docs: ${docs.path}`, ...(rows.length ? [table(rows)] : [])].join("\n");
}

/** Help for the root or a group: the commands under `path`, and the docs folder at the root. */
export function groupHelp(
  cli: GroupMeta & { readonly envFile: string | undefined; readonly helpAlias: boolean },
  path: readonly string[],
  commands: readonly Compiled[],
): string {
  const rows = commands.map((command): [string, string] => [
    command.path.join(" "),
    command.effect === "destructive" ? `${command.description} (destructive)` : command.description,
  ]);
  return [
    path.length
      ? ""
      : `${cli.name} ${cli.version}${cli.description ? ` — ${cli.description}` : ""}`,
    `Usage: ${[cli.name, ...path].join(" ")} <command> [flags]`,
    section("Commands", rows),
    section("Global flags", ALL_GLOBALS.map(globalRow)),
    environment(
      usersOfEach(commands).map((users) => ({ variable: users.variable, note: usedBy(users) })),
      cli.envFile,
    ),
    `Run "${cli.name} <command> --help"${cli.helpAlias ? ` or "${cli.name} help <command>"` : ""} for a command's flags and examples.`,
    OUTPUT_CONTRACT,
    docsSection(cli.docs),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function typeLabel(field: FieldSpec): string {
  if (field.kind === "boolean") return "";
  if (field.kind === "record") return " <key=value>...";
  const scalar = field.enum?.join("|") ?? (field.kind === "array" ? field.itemKind : field.kind);
  return ` <${scalar}>`;
}

function presence(required: boolean, fallback: FieldSpec["default"]): string {
  if (required) return "required";
  if (fallback !== undefined) return `default: ${JSON.stringify(fallback)}`;
  return "optional";
}

function severalNote(field: FieldSpec): string {
  if (field.kind === "array") return `; takes several values: ${severalValues(field)}`;
  if (field.kind === "record") return `; takes several pairs: ${severalPairs(field)}`;
  return "";
}

function flagRow(field: InputField, command: Compiled): [string, string] {
  const target = field.restates;
  const at = command.positionals.indexOf(field.key);
  const notes = [
    target ? "required without --dry-run" : presence(field.shownRequired, field.default),
    ...(at === -1 ? [] : [`positional ${at + 1}`]),
  ];
  const several = severalNote(field);
  return [
    target ? confirmForm(target) : `${spelledFlag(field)}${typeLabel(field)}`,
    `${field.description ?? ""} (${notes.join(", ")})${several}`.trim(),
  ];
}

/** The hint a usage failure gets when it carries none: how to call the command and where its help is. */
export function usageHint(cli: CliMeta, path: readonly string[], command?: Compiled): string {
  const label = [cli.name, ...path].join(" ");
  return command
    ? `Usage: ${usage(cli.name, command)}. Run "${label} --help" for flags and examples.`
    : `Run "${label} --help" for usage.`;
}

interface Users {
  readonly variable: FieldSpec;
  readonly required: readonly string[];
  readonly read: readonly string[];
}

/** Each variable the commands read, once, with the commands that need it set and those that only read it. */
function usersOfEach(commands: readonly Compiled[]): Users[] {
  const byName = new Map<string, Users>();
  for (const command of commands) {
    const name = command.path.join(" ");
    for (const variable of command.listedEnv.variables) {
      const known = byName.get(variable.key) ?? { variable, required: [], read: [] };
      byName.set(variable.key, {
        ...known,
        ...(variable.required
          ? { required: [...known.required, name] }
          : { read: [...known.read, name] }),
      });
    }
  }
  return [...byName.values()];
}

const usedBy = ({ required, read }: Users): string =>
  [
    ...(required.length ? [`required by ${required.join(", ")}`] : []),
    ...(read.length ? [`read by ${read.join(", ")}`] : []),
  ].join("; ");

function environment(
  rows: readonly { readonly variable: FieldSpec; readonly note: string }[],
  envFile: string | undefined,
): string {
  if (!rows.length) return "";
  const listed = section(
    "Environment",
    rows.map(({ variable, note }): [string, string] => [
      variable.key,
      `${variable.description ?? ""} (${note})`.trim(),
    ]),
  );
  return envFile ? `${listed}\n  Also read from ${envFile}; the environment wins.` : listed;
}

const appliedSchemaOf = (command: Compiled): z.ZodType | undefined =>
  command.shape.kind === "write" ? command.shape.applied : undefined;

export function commandHelp(cli: HelpMeta, command: Compiled): string {
  const examples = (command.examples ?? []).map(
    (example) =>
      `${example.description ? `  # ${example.description}\n` : ""}  ${exampleCall(cli.name, command, example.input).offered}`,
  );
  const target = command.confirm?.target;
  return [
    `Usage: ${usage(cli.name, command)}`,
    [
      command.description,
      ...(target ? [`Destructive: requires ${confirmForm(target)}.`] : []),
      ...(appliedSchemaOf(command)
        ? [
            "Applied Part: a failure part-way carries applied, what it had changed; --schema shows its shape.",
          ]
        : []),
      ...Object.entries(command.requires).map(
        ([field, value]) =>
          `Needs ${field}: ${typeof value === "string" ? value : value.join(" ")}`,
      ),
    ].join("\n"),
    section(
      "Flags",
      command.fields.map((field) => flagRow(field, command)),
    ),
    environment(
      command.listedEnv.variables.map((variable) => ({
        variable,
        note: presence(variable.required, variable.default),
      })),
      cli.envFile,
    ),
    section(
      "Errors",
      Object.entries(command.errors).map(([code, { exit, description }]): [string, string] => [
        code,
        `${ExitCode[exit]}  ${description}`,
      ]),
    ),
    examples.length ? `Examples:\n${examples.join("\n")}` : "",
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
  readonly effect: Effect;
  /** The input field naming what a write or destructive command changes. */
  readonly target?: string;
  /** Set on a List Command: the default of `--limit`. */
  readonly list?: { readonly limit: number };
  /** Set on a Job Command: the read job a `next` names when the wait ends, its own path for a read job. */
  readonly job?: { readonly resume: string };
  readonly positionals?: readonly string[];
  readonly input: JsonSchema;
  readonly output?: JsonSchema;
  readonly applied?: JsonSchema;
  readonly env?: JsonSchema;
  readonly requires?: RequirementFields;
  readonly errors?: PublishedErrors;
  readonly examples?: readonly PublishedExample[];
}

export interface CliDescription extends CliMeta {
  readonly description?: string;
  readonly globalFlags: Readonly<Record<string, string>>;
  readonly errors: PublishedErrors;
  readonly commands: readonly CommandDescription[];
  /** Set at the root of a CLI that declares a docs folder. */
  readonly docs?: Docs;
}

const publishErrors = (errors: ErrorCodes): PublishedErrors =>
  Object.fromEntries(
    Object.entries(errors).map(([code, { exit, description }]) => [
      code,
      { exitCode: ExitCode[exit], description },
    ]),
  );

/** The joined environment as one JSON Schema object. */
function envSchema(env: CompiledEnv): JsonSchema {
  const joined = z.object(
    Object.fromEntries(env.schemas.flatMap((schema) => Object.entries(schema.shape))),
  );
  const required = env.schemas.flatMap((schema) => {
    const part = toJsonSchema(schema, "input").required;
    return Array.isArray(part) ? part.filter((name) => typeof name === "string") : [];
  });
  return { ...toJsonSchema(joined, "input"), required: [...new Set(required)] };
}

function jobMark(command: Compiled): { readonly job?: { readonly resume: string } } {
  switch (command.shape.kind) {
    case "readJob":
      return { job: { resume: command.path.join(" ") } };
    case "writeJob":
      return { job: { resume: command.shape.resume.path.join(" ") } };
    default:
      return {};
  }
}

const SCHEMA_ID_PREFIX = "tag:duyquangnvx.github.io,2026:";

const containsRef = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(containsRef)
    : isSchema(value) && ("$ref" in value || Object.values(value).some(containsRef));

function embedded(
  cli: CliMeta,
  command: Compiled,
  role: "input" | "output" | "applied" | "env",
  schema: JsonSchema,
): JsonSchema {
  if (!containsRef(schema)) return schema;
  const words = [cli.name, cli.version, ...command.path, role].map(encodeURIComponent);
  return { $id: `${SCHEMA_ID_PREFIX}${words.join(":")}`, ...schema };
}

function inputSchema(command: Compiled): JsonSchema {
  const required = command.fields.filter((field) => field.shownRequired).map((field) => field.key);
  const schema = toJsonSchema(command.input, "input");
  return required.length ? { ...schema, required } : schema;
}

/** What `<command> --schema` prints: the same Compiled command help reads, for a machine. */
export function describeCommand(cli: CliMeta, command: Compiled): CommandDescription {
  const applied = appliedSchemaOf(command);
  return {
    command: command.path.join(" "),
    description: command.description,
    usage: usage(cli.name, command),
    effect: command.effect,
    ...(command.target === undefined ? {} : { target: command.target }),
    ...(command.shape.kind === "list" ? { list: { limit: command.shape.limit } } : {}),
    ...jobMark(command),
    ...(command.positionals.length ? { positionals: command.positionals } : {}),
    input: embedded(cli, command, "input", inputSchema(command)),
    ...(command.output
      ? { output: embedded(cli, command, "output", toJsonSchema(command.output, "output")) }
      : {}),
    ...(applied
      ? { applied: embedded(cli, command, "applied", toJsonSchema(applied, "output")) }
      : {}),
    ...(command.listedEnv.variables.length
      ? { env: embedded(cli, command, "env", envSchema(command.listedEnv)) }
      : {}),
    ...(Object.keys(command.requires).length ? { requires: command.requires } : {}),
    ...(Object.keys(command.errors).length ? { errors: publishErrors(command.errors) } : {}),
    ...(command.examples?.length
      ? {
          examples: command.examples.map((example) => {
            const { line, argv } = exampleCall(cli.name, command, example.input);
            return { line, argv };
          }),
        }
      : {}),
  };
}

/** What `--schema` prints for the root or a group: the commands under it, the framework's own codes, and the docs folder at the root. */
export function describeGroup(cli: GroupMeta, commands: readonly Compiled[]): CliDescription {
  return {
    name: cli.name,
    version: cli.version,
    ...(cli.description ? { description: cli.description } : {}),
    globalFlags: Object.fromEntries(
      Object.entries(GLOBAL_FLAGS).map(([name, flag]) => [`--${kebab(name)}`, flag.description]),
    ),
    errors: publishErrors(FRAMEWORK_ERRORS),
    commands: commands.map((command) => describeCommand(cli, command)),
    ...(cli.docs ? { docs: cli.docs } : {}),
  };
}
