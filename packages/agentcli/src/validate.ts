import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import type { InputField } from "./called-input.ts";
import { commandLineIssue } from "./command-line.ts";
import type { Command, CommandTree } from "./command.ts";
import { type Compiled, type CompiledTree, entriesOf } from "./compile.ts";
import { envOf } from "./env.ts";
import { CANCELLED, FRAMEWORK_ERRORS } from "./errors.ts";
import { GLOBAL_FLAGS } from "./global-flags.ts";
import { isHelpTopic } from "./help-topic.ts";
import { joinedNames } from "./internal/sentence.ts";
import {
  dereferenced,
  type FieldSpec,
  fieldsFrom,
  isSchema,
  type JsonSchema,
  type RefScope,
  refScope,
  toJsonSchema,
} from "./schema.ts";
import { fieldEntries } from "./shape.ts";

const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;
const COMMAND_WORD = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const CAMEL_CASE = /^[a-z][a-zA-Z0-9]*$/;

const CREDENTIAL_WORDS: readonly (readonly string[])[] = [
  ["password"],
  ["secret"],
  ["api", "key"],
  ["access", "token"],
  ["auth", "token"],
  ["private", "key"],
  ["credential"],
  ["credentials"],
];

function looksLikeCredential(key: string): boolean {
  const words = (key.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((w) => w.toLowerCase());
  return CREDENTIAL_WORDS.some((needle) =>
    words.some((_, i) => needle.every((word, j) => words[i + j] === word)),
  );
}

const isZod = (value: unknown): value is z.core.$ZodType => value instanceof z.core.$ZodType;

/** Whether the schema, or a union branch or wrapped schema in it, coerces what it is given. */
function coerces(schema: z.core.$ZodType): boolean {
  const def = schema._zod.def;
  if ("coerce" in def && def.coerce === true) return true;
  if ("innerType" in def && isZod(def.innerType)) return coerces(def.innerType);
  return "options" in def && Array.isArray(def.options) && def.options.filter(isZod).some(coerces);
}

const UNCONSTRAINING_KEYWORDS: readonly string[] = ["description", "default", "$defs"];

function admitsString(node: JsonSchema, scope: RefScope): boolean {
  const at = dereferenced(node, scope);
  if (at.kind === "cycle") return false;
  const { schema } = at;
  const variants = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(variants)) {
    return variants.filter(isSchema).some((variant) => admitsString(variant, at.scope));
  }
  if (schema.type === "string" || typeof schema.const === "string") return true;
  if (Array.isArray(schema.enum)) return schema.enum.some((value) => typeof value === "string");
  return Object.keys(schema).every((key) => UNCONSTRAINING_KEYWORDS.includes(key));
}

// Read from the input JSON Schema rather than by parsing a sample, so author transforms and refinements never run in createCli.
function acceptsStrings(schema: z.ZodType): boolean {
  if (coerces(schema)) return true;
  const root = toJsonSchema(schema, "input");
  return admitsString(root, refScope(root, "The env check that a variable takes strings"));
}

type Checkable = Pick<
  Compiled,
  "path" | "summary" | "fields" | "listedEnv" | "errors" | "positionals"
>;

const uncompiledOf = (definition: Command, path: readonly string[]): Checkable => ({
  path,
  summary: definition.summary,
  fields: fieldsFrom(definition.input).map((field) => ({
    ...field,
    shownRequired: field.required,
    owner: "author",
    restates: undefined,
  })),
  listedEnv: envOf(definition.env ? [definition.env] : []),
  errors: definition.errors ?? {},
  positionals: definition.positionals ?? [],
});

/** Why a command is not callable or not self-explanatory to an agent reading only its help, one line each. */
export function commandIssues(definitions: CommandTree, tree: CompiledTree): string[] {
  const byPath = new Map(tree.commands.map((command) => [JSON.stringify(command.path), command]));
  const checked = entriesOf(definitions, []).map(([definition, path]) => {
    const compiled = byPath.get(JSON.stringify(path));
    return compiled
      ? { command: compiled, examples: exampleIssues(compiled) }
      : { command: uncompiledOf(definition, path), examples: [] };
  });
  const commands = checked.map(({ command }) => command);
  return [
    ...nameIssues(commands),
    ...checked.flatMap(({ command, examples }) => definitionIssues(command, examples)),
    ...envSchemaIssues(commands),
  ];
}

function envIssues(command: Checkable): string[] {
  return command.listedEnv.schemas.flatMap((schema) =>
    fieldEntries(schema).flatMap(([name, variable]) => [
      ...(UPPER_SNAKE.test(name) ? [] : [`Env variable "${name}" is not UPPER_SNAKE_CASE.`]),
      ...(variable.description?.trim() ? [] : [`Env variable "${name}" has no .describe().`]),
      ...(acceptsStrings(variable)
        ? []
        : [`Env variable "${name}" rejects every string; use z.coerce or z.stringbool.`]),
    ]),
  );
}

/** A variable declared with two JSON Schemas, by two commands or within one command's join, which one help line and one env file cannot both serve. */
function envSchemaIssues(commands: readonly Checkable[]): string[] {
  const first = new Map<string, { readonly schema: JsonSchema; readonly at: string }>();
  return commands.flatMap((command) => {
    const at = command.path.join(" ");
    return command.listedEnv.schemas.flatMap((declaration) =>
      fieldEntries(declaration).flatMap(([name, variable]) => {
        const schema = toJsonSchema(variable, "input");
        const earlier = first.get(name);
        if (!earlier) {
          first.set(name, { schema, at });
          return [];
        }
        if (isDeepStrictEqual(earlier.schema, schema)) return [];
        const where =
          earlier.at === at
            ? "with two different schemas"
            : `with a different schema in "${earlier.at}"`;
        return [
          `${at}: Env variable "${name}" is declared ${where}; export one schema and reuse it.`,
        ];
      }),
    );
  });
}

/** Each command or group name that is not one word a caller can type, once per path. */
function nameIssues(commands: readonly Checkable[]): string[] {
  const paths = new Map<string, string>();
  for (const { path } of commands) {
    path.forEach((name, index) => {
      const at = path.slice(0, index + 1).join(" ");
      if (!COMMAND_WORD.test(name)) {
        paths.set(at, `${at}: Name "${name}" is not a lowercase kebab-case word.`);
      } else if (index === 0 && isHelpTopic(name)) {
        paths.set(at, `${at}: Name "${name}" is a Help Topic's; name the command something else.`);
      }
    });
  }
  return [...paths.values()];
}

const SUMMARY_MAX = 80;

function oneLineIssue(text: string, named: string): string | undefined {
  if (/[\r\n]/.test(text)) return `${named} spans more than one line`;
  if (text.length > SUMMARY_MAX) return `${named} is ${text.length} characters`;
  return undefined;
}

function summaryIssues(summary: string | undefined): string[] {
  if (!summary?.trim()) return ["Command has no summary."];
  const issue = oneLineIssue(summary, "Summary");
  return issue
    ? [`${issue}; keep it to one line of at most ${SUMMARY_MAX}, and put the rest in description.`]
    : [];
}

export function cliDescriptionIssues(description: string | undefined): string[] {
  const issue =
    description === undefined ? undefined : oneLineIssue(description, "The CLI's description");
  return issue ? [`${issue}; keep it to one line of at most ${SUMMARY_MAX}.`] : [];
}

function definitionIssues(command: Checkable, examples: readonly string[]): string[] {
  return [
    ...summaryIssues(command.summary),
    ...fieldIssues(command.fields),
    ...envIssues(command),
    ...errorCodeIssues(command),
    ...positionalIssues(
      command.fields.filter((field) => field.owner === "author"),
      command.positionals,
    ),
    ...examples,
  ].map((issue) => `${command.path.join(" ")}: ${issue}`);
}

/** Issues with the author's input fields; the framework's own, such as `limit`, are not the author's to fix. */
function fieldIssues(fields: readonly InputField[]): string[] {
  return fields.flatMap((field) => {
    if (field.owner === "framework") return [];
    const negated = fields.find(
      (other) => other.kind === "boolean" && `--no-${other.flag.slice(2)}` === field.flag,
    );
    return [
      ...(field.description?.trim() ? [] : [`Input field "${field.key}" has no .describe().`]),
      ...(CAMEL_CASE.test(field.key)
        ? []
        : [
            `Input field "${field.key}" is not camelCase, so its flag cannot be --kebab-case of it.`,
          ]),
      ...(Object.hasOwn(GLOBAL_FLAGS, field.key)
        ? [`Input field "${field.key}" collides with the global ${field.flag} flag.`]
        : []),
      ...(negated
        ? [`Input field "${field.key}" is spelled ${field.flag}, which negates "${negated.key}".`]
        : []),
      ...(looksLikeCredential(field.key)
        ? [
            `Input field "${field.key}" looks like a credential; read it from env so it stays out of shell history and agent context.`,
          ]
        : []),
    ];
  });
}

function errorCodeIssues(command: Checkable): string[] {
  return Object.entries(command.errors).flatMap(([code, { description }]) => [
    ...(UPPER_SNAKE.test(code) ? [] : [`Error code "${code}" is not UPPER_SNAKE_CASE.`]),
    ...(description?.trim() ? [] : [`Error code "${code}" has no description.`]),
    ...(Object.hasOwn(FRAMEWORK_ERRORS, code) || code === CANCELLED
      ? [`Error code "${code}" is one the framework already uses.`]
      : []),
  ]);
}

function positionalIssues(fields: readonly FieldSpec[], positionals: readonly string[]): string[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  return positionals.flatMap((key, index) => {
    if (positionals.indexOf(key) !== index)
      return [`Positional "${key}" is listed more than once.`];
    const field = byKey.get(key);
    const optional = positionals
      .slice(0, index)
      .find((earlier) => byKey.get(earlier)?.required === false);
    return [
      ...(field ? [] : [`Positional "${key}" is not an input field.`]),
      ...(field?.kind === "record"
        ? [
            `Record positional "${key}" takes key=value pairs only as a flag; remove it from positionals.`,
          ]
        : []),
      ...(field?.kind === "array" && index !== positionals.length - 1
        ? [`Array positional "${key}" must be last.`]
        : []),
      ...(field?.required && optional
        ? [
            `Optional positional "${optional}" comes before required "${key}", so "${key}" cannot be passed positionally alone.`,
          ]
        : []),
    ];
  });
}

function exampleIssues(command: Compiled): string[] {
  const label = command.path.join(" ");
  const requiredByEffect = command.fields.filter((field) => field.shownRequired && !field.required);
  return (command.examples ?? []).flatMap((example, index) => {
    const issue = commandLineIssue(command, example.input, label);
    if (issue) return [`Example ${index + 1} ${issue}`];
    const missing = requiredByEffect
      .filter((field) => example.input[field.key] === undefined)
      .map((field) => field.flag);
    return missing.length
      ? [
          `Example ${index + 1} leaves out ${joinedNames(missing)}, which a ${command.effect} command requires.`,
        ]
      : [];
  });
}
