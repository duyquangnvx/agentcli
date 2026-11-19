import { inspect, isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { parse, renderConfirmed } from "./command-line.ts";
import { type Compiled, GLOBAL_FLAGS, type InputField } from "./compile.ts";
import { CANCELLED, CliError, FRAMEWORK_ERRORS } from "./errors.ts";
import { type FieldSpec, isSchema, type JsonSchema, toJsonSchema } from "./schema.ts";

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

const ANNOTATIONS: readonly string[] = ["description", "default"];

function admitsString(schema: JsonSchema): boolean {
  const variants = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(variants)) return variants.filter(isSchema).some(admitsString);
  if (schema.type === "string" || typeof schema.const === "string") return true;
  if (Array.isArray(schema.enum)) return schema.enum.some((value) => typeof value === "string");
  return Object.keys(schema).every((key) => ANNOTATIONS.includes(key));
}

// Read from the input JSON Schema rather than by parsing a sample, so author transforms and refinements never run in createCli.
const acceptsStrings = (schema: z.ZodType): boolean =>
  coerces(schema) || admitsString(toJsonSchema(schema, "input"));

const firstIssue = (error: z.ZodError): string => {
  const first = error.issues[0];
  return `${first?.path.join(".")}: ${first?.message}`;
};

/** Why a command is not callable or not self-explanatory to an agent reading only its help, one line each. */
export function commandIssues(commands: readonly Compiled[]): string[] {
  return [
    ...nameIssues(commands),
    ...commands.flatMap(definitionIssues),
    ...envSchemaIssues(commands),
  ];
}

function envIssues(command: Compiled): string[] {
  return command.env.schemas.flatMap((schema) =>
    Object.entries(schema.shape).flatMap(([name, variable]) => [
      ...(UPPER_SNAKE.test(name) ? [] : [`Env variable "${name}" is not UPPER_SNAKE_CASE.`]),
      ...(variable.description?.trim() ? [] : [`Env variable "${name}" has no .describe().`]),
      ...(acceptsStrings(variable)
        ? []
        : [`Env variable "${name}" rejects every string; use z.coerce or z.stringbool.`]),
    ]),
  );
}

/** A variable declared with two JSON Schemas, by two commands or within one command's join, which one help line and one env file cannot both serve. */
function envSchemaIssues(commands: readonly Compiled[]): string[] {
  const first = new Map<string, { readonly schema: JsonSchema; readonly at: string }>();
  return commands.flatMap((command) => {
    const at = command.path.join(" ");
    return command.env.schemas.flatMap((declaration) =>
      Object.entries(declaration.shape).flatMap(([name, variable]) => {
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
function nameIssues(commands: readonly Compiled[]): string[] {
  const paths = new Map<string, string>();
  for (const { path } of commands) {
    path.forEach((name, index) => {
      if (!COMMAND_WORD.test(name)) {
        const at = path.slice(0, index + 1).join(" ");
        paths.set(at, `${at}: Name "${name}" is not a lowercase kebab-case word.`);
      }
    });
  }
  return [...paths.values()];
}

function definitionIssues(command: Compiled): string[] {
  const label = command.path.join(" ");
  return [
    ...(command.description?.trim() ? [] : ["Command has no description."]),
    ...fieldIssues(command.fields),
    ...envIssues(command),
    ...errorCodeIssues(command),
    ...positionalIssues(
      command.fields.filter((field) => field.owner === "author"),
      command.positionals,
    ),
    ...exampleIssues(command, label),
  ].map((issue) => `${label}: ${issue}`);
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

function errorCodeIssues(command: Compiled): string[] {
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

// A shell argument is a C string of bytes: NUL ends it, and a lone surrogate has no UTF-8 encoding.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** What in `word` no shell argument carries byte for byte, if anything. */
function uncarried(word: string): string | undefined {
  if (word.includes("\u0000")) return "a NUL character";
  if (LONE_SURROGATE.test(word)) return "a lone surrogate";
  return undefined;
}

/** Why a rendered word of `input` cannot be a shell argument, naming the field it renders. */
function shellIssue(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
): string | undefined {
  for (const field of command.fields) {
    if (input[field.key] === undefined) continue;
    const words = renderConfirmed(command, { [field.key]: input[field.key] });
    const what = words.map(uncarried).find((found) => found !== undefined);
    if (what) return `${field.flag} holds ${what}, which a shell argument cannot carry`;
  }
  return undefined;
}

/** A field's value through the field's own schema, so a coercion or transform reads the same on both sides. */
const fieldValue = (
  command: Compiled,
  key: string,
  value: unknown,
): { readonly ok: true; readonly data: unknown } | { readonly ok: false } => {
  const result = command.input.shape[key]?.safeParse(value);
  return result?.success ? { ok: true, data: result.data } : { ok: false };
};

/** Why `input` does not come back from its own Command Line, or undefined when it does. Only the fields `input` holds are compared, so a default computed per call never differs. */
function roundTrip(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  const uncarriable = shellIssue(command, input);
  if (uncarriable) return uncarriable;
  let values: Readonly<Record<string, unknown>>;
  try {
    values = parse(command, renderConfirmed(command, input), label).values;
  } catch (error) {
    if (error instanceof CliError) return error.message;
    throw error;
  }
  const result = command.input.safeParse(values);
  if (!result.success) return firstIssue(result.error);
  const changed = command.fields.find(
    (field) =>
      Object.hasOwn(input, field.key) &&
      !isDeepStrictEqual(
        fieldValue(command, field.key, values[field.key]),
        fieldValue(command, field.key, input[field.key]),
      ),
  );
  return changed ? `${changed.flag} parses back as ${inspect(values[changed.key])}` : undefined;
}

/** Why `input` cannot be handed to a caller as a Command Line of `command`, or undefined when it can. */
export function commandLineIssue(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  const result = command.input.safeParse(input);
  if (!result.success) return `fails the input schema: ${firstIssue(result.error)}`;
  const broken = roundTrip(command, input, label);
  return broken ? `does not survive its command line: ${broken}` : undefined;
}

function exampleIssues(command: Compiled, label: string): string[] {
  return (command.examples ?? []).flatMap((example, index) => {
    const issue = commandLineIssue(command, example.input, label);
    return issue ? [`Example ${index + 1} ${issue}`] : [];
  });
}
