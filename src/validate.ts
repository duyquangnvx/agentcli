import type { z } from "zod";
import {
  type AnyCommand,
  type CommandTree,
  effectOf,
  flatten,
  inputOf,
  LIST_FIELDS,
} from "./command.ts";
import { type CommandLine, commandLineOf, GLOBAL_FLAGS } from "./command-line.ts";
import { envFields } from "./env.ts";
import { CliError, FRAMEWORK_ERRORS } from "./errors.ts";
import { type FieldSpec, type JsonSchema, toJsonSchema } from "./schema.ts";

const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;
const CREDENTIAL_WORDS = [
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
    words.some((_, i) => needle.every((w, j) => words[i + j] === w)),
  );
}

function isCoerced(schema: z.ZodType): boolean {
  const def = schema._zod.def;
  if ("coerce" in def && def.coerce === true) return true;
  return "innerType" in def && isCoerced(def.innerType as z.ZodType);
}

const ANNOTATIONS = new Set(["description", "default"]);

function admitsString(schema: JsonSchema): boolean {
  const variants: JsonSchema[] | undefined = schema.anyOf ?? schema.oneOf;
  if (variants) return variants.some(admitsString);
  if (schema.type === "string" || typeof schema.const === "string") return true;
  if (schema.enum) return schema.enum.some((v: unknown) => typeof v === "string");
  return Object.keys(schema).every((key) => ANNOTATIONS.has(key));
}

// Read from the input JSON Schema rather than by parsing a sample, so author transforms and refinements never run at construction.
const acceptsStrings = (schema: z.ZodType): boolean =>
  isCoerced(schema) || admitsString(toJsonSchema(schema, "input"));

const firstIssue = (error: z.ZodError): string => {
  const first = error.issues[0];
  return `${first?.path.join(".")}: ${first?.message}`;
};

/** Why `input` does not come back from its own Command Line, or undefined when it does. */
function roundTrip(
  line: CommandLine,
  schema: z.ZodObject,
  input: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  let values: Readonly<Record<string, unknown>>;
  try {
    values = line.parse(line.render(input), label).values;
  } catch (error) {
    if (error instanceof CliError) return error.message;
    throw error;
  }
  const result = schema.safeParse(values);
  return result.success ? undefined : firstIssue(result.error);
}

type EnvDescriptions = Map<string, { description?: string; declaredIn: string }>;

/** Fails unless every command is callable and self-explanatory to an agent that has only `--help` to go on. */
export function validateCommands(tree: CommandTree): void {
  const envDescriptions: EnvDescriptions = new Map();
  const issues = flatten(tree).flatMap(({ path, command }) => {
    const label = path.join(" ");
    const line = commandLineOf(command);
    return [
      ...(command.description?.trim() ? [] : ["Command has no description."]),
      ...fieldIssues(line.fields),
      ...envIssues(command, label, envDescriptions),
      ...errorCodeIssues(command),
      ...positionalIssues(line.fields, line.positionals),
      ...listIssues(command),
      ...exampleIssues(command, line, label),
    ].map((message) => `  ${label}: ${message}`);
  });
  if (issues.length) throw new Error(["Invalid command definitions:", ...issues].join("\n"));
}

function fieldIssues(fields: readonly FieldSpec[]): string[] {
  return fields.flatMap((field) => {
    const issues: string[] = [];
    if (!field.description?.trim()) issues.push(`Input field "${field.key}" has no .describe().`);
    if (Object.hasOwn(GLOBAL_FLAGS, field.key)) {
      issues.push(`Input field "${field.key}" collides with the global ${field.flag} flag.`);
    }
    const negated = fields.find(
      (other) => other.kind === "boolean" && `--no-${other.flag.slice(2)}` === field.flag,
    );
    if (negated)
      issues.push(
        `Input field "${field.key}" is spelled ${field.flag}, which negates "${negated.key}".`,
      );
    if (looksLikeCredential(field.key))
      issues.push(
        `Input field "${field.key}" looks like a credential; read it from env so it stays out of shell history and agent context.`,
      );
    return issues;
  });
}

/** Records each variable's description in `seen`, so a later command that describes it differently is caught. */
function envIssues(command: AnyCommand, label: string, seen: EnvDescriptions): string[] {
  return envFields(command).flatMap((variable) => {
    const issues: string[] = [];
    const name = variable.key;
    if (!variable.description?.trim()) issues.push(`Env variable "${name}" has no .describe().`);
    if (!UPPER_SNAKE.test(name)) issues.push(`Env variable "${name}" is not UPPER_SNAKE_CASE.`);
    if (!acceptsStrings(command.env.shape[name]))
      issues.push(`Env variable "${name}" rejects every string; use z.coerce or z.stringbool.`);
    const earlier = seen.get(name);
    if (!earlier) seen.set(name, { description: variable.description, declaredIn: label });
    else if (earlier.description !== variable.description)
      issues.push(
        `Env variable "${name}" is described differently in "${earlier.declaredIn}"; export one schema and reuse it.`,
      );
    return issues;
  });
}

function errorCodeIssues(command: AnyCommand): string[] {
  return Object.entries(command.errors ?? {}).flatMap(([code, { description }]) => [
    ...(UPPER_SNAKE.test(code) ? [] : [`Error code "${code}" is not UPPER_SNAKE_CASE.`]),
    ...(description?.trim() ? [] : [`Error code "${code}" has no description.`]),
    ...(Object.hasOwn(FRAMEWORK_ERRORS, code)
      ? [`Error code "${code}" is one the framework already uses.`]
      : []),
  ]);
}

function positionalIssues(fields: readonly FieldSpec[], positionals: readonly string[]): string[] {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  return positionals.flatMap((key, index) => {
    if (positionals.indexOf(key) !== index)
      return [`Positional "${key}" is listed more than once.`];
    const issues: string[] = [];
    const field = byKey.get(key);
    if (!field) issues.push(`Positional "${key}" is not an input field.`);
    else if (field.kind === "array" && index !== positionals.length - 1) {
      issues.push(`Array positional "${key}" must be last.`);
    }
    const optional = positionals
      .slice(0, index)
      .find((earlier) => byKey.get(earlier)?.required === false);
    if (field?.required && optional) {
      issues.push(
        `Optional positional "${optional}" comes before required "${key}", so "${key}" cannot be passed positionally alone.`,
      );
    }
    return issues;
  });
}

function listIssues(command: AnyCommand): string[] {
  if (!command.list) return [];
  const { limit } = command.list;
  return [
    ...(Number.isInteger(limit) && limit >= 1
      ? []
      : [`list.limit must be an integer of at least 1, got ${limit}.`]),
    ...(effectOf(command) === "read" ? [] : ['A List Command must have effect "read".']),
    ...(command.output?._zod.def.type === "array"
      ? []
      : ["A List Command's output must be a z.array()."]),
    ...LIST_FIELDS.filter((key) => Object.hasOwn(command.input.shape, key)).map(
      (key) => `Input field "${key}" is added by list; remove it from input.`,
    ),
  ];
}

function exampleIssues(command: AnyCommand, line: CommandLine, label: string): string[] {
  return command.examples.flatMap((example, index) => {
    const result = inputOf(command).safeParse(example.input);
    if (!result.success) {
      return [`Example ${index + 1} fails the input schema: ${firstIssue(result.error)}`];
    }
    const reparsed = roundTrip(line, inputOf(command), example.input, label);
    return reparsed ? [`Example ${index + 1} does not survive its command line: ${reparsed}`] : [];
  });
}
