import { z } from "zod";

import { confirmForm, type InputField } from "./called-input.ts";
import { exampleCall, spelledFlag, usage } from "./command-line.ts";
import type { Compiled, Effect } from "./compile.ts";
import type { CompiledEnv } from "./env.ts";
import { type ErrorCodes, ExitCode, FRAMEWORK_ERRORS } from "./errors.ts";
import { severalPairs, severalValues } from "./field-words.ts";
import { GLOBAL_FLAGS, type GlobalName } from "./global-flags.ts";
import { HELP_TOPICS, type HelpTopic } from "./help-topic.ts";
import { type Block, type Layout, layout, type Section, type Text } from "./internal/layout.ts";
import type { RequirementFields } from "./internal/requirement-fields.ts";
import { agreeing, joinedNames } from "./internal/sentence.ts";
import { exitClassWords, OUTPUT_CONTRACT, outputGist } from "./output.ts";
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
  readonly helpAlias: boolean;
}

const rowsOf = (rows: readonly (readonly [Text, Text])[]): Block[] =>
  rows.length ? [{ kind: "rows", rows }] : [];

const titled = (title: string, rows: readonly (readonly [Text, Text])[]): Section =>
  rows.length ? [{ kind: "heading", text: `${title}:` }, ...rowsOf(rows)] : [];

const name = (text: string, type = ""): Text => [
  { text, style: "bold" },
  ...(type ? [{ text: type, style: "dim" } as const] : []),
];

const globalRow = (flag: GlobalName): [Text, Text] => [
  name(`--${kebab(flag)}`, GLOBAL_FLAGS[flag].takesValue ? " <value>" : ""),
  GLOBAL_FLAGS[flag].description,
];

const ALL_GLOBALS = Object.keys(GLOBAL_FLAGS).filter((name): name is GlobalName =>
  Object.hasOwn(GLOBAL_FLAGS, name),
);

function docsSection(docs: Docs | null): Section {
  if (!docs) return [];
  const rows = docs.files.map((file): [string, string] => [file.path, file.title ?? ""]);
  return [{ kind: "text", text: `Docs: ${docs.path}` }, ...rowsOf(rows)];
}

const summaryOf = (command: Compiled): Text =>
  command.effect === "destructive"
    ? [{ text: `${command.summary} ` }, { text: "(destructive)", style: "dim" }]
    : command.summary;

function commandSections(path: readonly string[], commands: readonly Compiled[]): Section[] {
  const groups = new Map<string, [Text, Text][]>();
  for (const command of commands) {
    const words = command.path.slice(path.length);
    const group = words.length > 1 ? (words[0] ?? "") : "";
    const rest = words.length > 1 ? words.slice(1) : words;
    groups.set(group, [...(groups.get(group) ?? []), [name(rest.join(" ")), summaryOf(command)]]);
  }
  const single = groups.get("") ?? [];
  return [
    titled("Commands", single),
    ...[...groups].filter(([group]) => group !== "").map(([group, rows]) => titled(group, rows)),
  ];
}

/** Help for the root or a group: the commands under `path`, and the docs folder at the root. */
export function groupHelp(
  cli: GroupMeta & { readonly envFile: string | undefined; readonly helpAlias: boolean },
  path: readonly string[],
  commands: readonly Compiled[],
  how: Layout,
): string {
  const text = (line: string): Section => [{ kind: "text", text: line }];
  return layout(
    [
      path.length
        ? []
        : text(`${cli.name} ${cli.version}${cli.description ? ` — ${cli.description}` : ""}`),
      text(`Usage: ${[cli.name, ...path].join(" ")} <command> [flags]`),
      ...commandSections(path, commands),
      titled("Global flags", ALL_GLOBALS.map(globalRow)),
      environment(
        usersOfEach(commands).map((users) => ({
          variable: users.variable,
          note: usedBy(users, commands.length),
        })),
        cli.envFile,
      ),
      text(
        `Run "${cli.name} <command> --help"${cli.helpAlias ? ` or "${cli.name} help <command>"` : ""} for a command's flags and examples.`,
      ),
      ...(path.length ? [] : outputSections(cli.name, cli.helpAlias, commands)),
      docsSection(cli.docs),
    ],
    how,
  );
}

const errorRows = (errors: ErrorCodes): [Text, Text][] =>
  Object.entries(errors).map(([code, { exit, description }]) => [
    name(code),
    `${ExitCode[exit]}  ${description}`,
  ]);

function resourcesOf(commands: readonly Compiled[]): Compiled["resources"] {
  const seen = new Map<unknown, Compiled["resources"][number]>();
  for (const resource of commands.flatMap((command) => command.resources)) {
    if (!seen.has(resource.resource)) seen.set(resource.resource, resource);
  }
  return [...seen.values()];
}

function topicSections(topic: HelpTopic, commands: readonly Compiled[]): Section[] {
  switch (topic) {
    case "output":
      return [[{ kind: "text", text: OUTPUT_CONTRACT }]];
    case "errors":
      return [
        titled(
          "Exit codes",
          Object.entries(ExitCode).map(([name, code]): [string, string] => [
            String(code),
            exitClassWords(name),
          ]),
        ),
        titled("Framework errors", errorRows(FRAMEWORK_ERRORS)),
        ...resourcesOf(commands).map(({ name, resource }) =>
          titled(`From ${name}`, errorRows(resource.errors ?? {})),
        ),
      ];
  }
}

function outputSections(
  cliName: string,
  helpAlias: boolean,
  commands: readonly Compiled[],
): Section[] {
  if (helpAlias) return [[{ kind: "text", text: outputGist(cliName) }]];
  return HELP_TOPICS.flatMap((topic) => topicSections(topic, commands));
}

/** A Help Topic, about the CLI whose commands are `commands`. */
export function topicHelp(topic: HelpTopic, commands: readonly Compiled[], how: Layout): string {
  return layout(topicSections(topic, commands), how);
}

function typeLabel(field: FieldSpec): string {
  if (field.kind === "boolean") return "";
  if (field.kind === "record") return " <key=value>...";
  const scalar = field.enum?.join("|") ?? (field.kind === "array" ? field.itemKind : field.kind);
  return field.kind === "array" ? ` <${scalar}>...` : ` <${scalar}>`;
}

function presence(required: boolean, fallback: FieldSpec["default"]): string | undefined {
  if (required) return "required";
  if (fallback !== undefined) return `default: ${JSON.stringify(fallback)}`;
  return undefined;
}

function noted(description: string | undefined, notes: readonly (string | undefined)[]): Text {
  const given = notes.filter((note) => note !== undefined);
  const said = description?.trim() ?? "";
  if (!given.length) return said;
  return [...(said ? [{ text: `${said} ` }] : []), { text: `(${given.join(", ")})`, style: "dim" }];
}

function flagRow(field: InputField, command: Compiled): [Text, Text] {
  const target = field.restates;
  const at = command.positionals.indexOf(field.key);
  return [
    target ? name(confirmForm(target)) : name(spelledFlag(field), typeLabel(field)),
    noted(field.description, [
      target ? "required without --dry-run" : presence(field.shownRequired, field.default),
      ...(at === -1 ? [] : [`positional ${at + 1}`]),
    ]),
  ];
}

function severalWay(field: FieldSpec): string | undefined {
  if (field.kind === "array") return `values: ${severalValues(field)}`;
  if (field.kind === "record") return `pairs: ${severalPairs(field)}`;
  return undefined;
}

function severalNotes(fields: readonly FieldSpec[]): string[] {
  const ways = new Map<string, { readonly way: string; readonly flags: readonly string[] }>();
  for (const field of fields) {
    const way = severalWay(field);
    if (way === undefined) continue;
    const key = way.replaceAll(field.flag, "\0");
    const known = ways.get(key) ?? { way, flags: [] };
    ways.set(key, { ...known, flags: [...known.flags, field.flag] });
  }
  return [...ways.values()].map(
    ({ way, flags }) =>
      `${joinedNames(flags)} ${agreeing(flags, "takes", "each take")} several ${way}.`,
  );
}

function flagsSection(command: Compiled): Section {
  const notes = severalNotes(command.fields);
  return [
    ...titled(
      "Flags",
      command.fields.map((field) => flagRow(field, command)),
    ),
    ...(notes.length ? [{ kind: "notes", notes } as const] : []),
  ];
}

function errorsSection(cli: HelpMeta, command: Compiled): Section {
  if (!cli.helpAlias) return titled("Errors", errorRows(command.errors));
  const fromResources = command.resources
    .map(({ name, resource }) => ({ name, codes: Object.keys(resource.errors ?? {}) }))
    .filter(({ codes }) => codes.length);
  const resourceCodes = new Set(fromResources.flatMap(({ codes }) => codes));
  const rows = errorRows(
    Object.fromEntries(Object.entries(command.errors).filter(([code]) => !resourceCodes.has(code))),
  );
  const folded = fromResources.length
    ? [
        `Also: ${fromResources.map(({ name, codes }) => `${codes.join(", ")} (from ${name})`).join(", ")}; run "${cli.name} help errors" for what they mean.`,
      ]
    : [];
  if (!rows.length && !folded.length) return [];
  return [
    { kind: "heading", text: "Errors:" },
    ...rowsOf(rows),
    ...(folded.length ? [{ kind: "notes", notes: folded } as const] : []),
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
  readonly requiredBy: number;
}

/** Each variable the commands read, once, with how many of them need it set. */
function usersOfEach(commands: readonly Compiled[]): Users[] {
  const byName = new Map<string, Users>();
  for (const variable of commands.flatMap((command) => command.listedEnv.variables)) {
    const known = byName.get(variable.key) ?? { variable, requiredBy: 0 };
    byName.set(variable.key, {
      ...known,
      requiredBy: known.requiredBy + (variable.required ? 1 : 0),
    });
  }
  return [...byName.values()];
}

function usedBy({ requiredBy }: Users, commandCount: number): string | undefined {
  if (!requiredBy) return undefined;
  return requiredBy === commandCount ? "required" : "required by some commands";
}

function environment(
  rows: readonly { readonly variable: FieldSpec; readonly note: string | undefined }[],
  envFile: string | undefined,
): Section {
  if (!rows.length) return [];
  return [
    ...titled(
      "Environment",
      rows.map(({ variable, note }): [Text, Text] => [
        name(variable.key),
        noted(variable.description, [note]),
      ]),
    ),
    ...(envFile
      ? [{ kind: "notes", notes: [`Also read from ${envFile}; the environment wins.`] } as const]
      : []),
  ];
}

const appliedSchemaOf = (command: Compiled): z.ZodType | undefined =>
  command.shape.kind === "write" ? command.shape.applied : undefined;

function examplesSection(cli: HelpMeta, command: Compiled): Section {
  const lines = (command.examples ?? []).flatMap((example): Text[] => [
    ...(example.description ? [[{ text: `# ${example.description}`, style: "dim" } as const]] : []),
    exampleCall(cli.name, command, example.input).offered,
  ]);
  return lines.length
    ? [
        { kind: "heading", text: "Examples:" },
        { kind: "lines", lines },
      ]
    : [];
}

export function commandHelp(cli: HelpMeta, command: Compiled, how: Layout): string {
  const target = command.confirm?.target;
  const text = (line: string): Block => ({ kind: "text", text: line });
  return layout(
    [
      [text(`Usage: ${usage(cli.name, command)}`)],
      [
        command.summary,
        ...(command.description === undefined ? [] : [command.description]),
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
      ].map(text),
      flagsSection(command),
      environment(
        command.listedEnv.variables.map((variable) => ({
          variable,
          note: presence(variable.required, variable.default),
        })),
        cli.envFile,
      ),
      errorsSection(cli, command),
      examplesSection(cli, command),
      titled("Also", command.globals.filter((name) => name !== "help").map(globalRow)),
      [
        text(
          cli.helpAlias
            ? `Run "${cli.name} help output" for the output format and "${cli.name} help errors" for exit codes.`
            : `Run "${cli.name} --help" for the output format and exit codes.`,
        ),
      ],
    ],
    how,
  );
}

interface PublishedExample {
  readonly line: string;
  readonly argv: readonly string[];
}

type PublishedErrors = Readonly<Record<string, { exitCode: number; description: string }>>;

export interface CommandDescription {
  readonly command: string;
  readonly summary: string;
  readonly description?: string;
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
    summary: command.summary,
    ...(command.description === undefined ? {} : { description: command.description }),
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
