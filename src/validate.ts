import type { z } from "zod";
import { type CommandTree, flatten } from "./command.js";
import {
  type CommandLine,
  commandLineOf,
  GLOBAL_FLAGS,
} from "./command-line.js";
import { envFields } from "./env.js";
import { UsageError } from "./errors.js";
import { type JsonSchema, toJsonSchema } from "./schema.js";

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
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
  const words = (key.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map(
    (w) => w.toLowerCase(),
  );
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
  if (schema.enum)
    return schema.enum.some((v: unknown) => typeof v === "string");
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
    if (error instanceof UsageError) return error.message;
    throw error;
  }
  const result = schema.safeParse(values);
  return result.success ? undefined : firstIssue(result.error);
}

/** Fails unless every command is callable and self-explanatory to an agent that has only `--help` to go on. */
export function validateCommands(tree: CommandTree): void {
  const issues: string[] = [];
  const envDescriptions = new Map<
    string,
    { description?: string; declaredIn: string }
  >();
  for (const { path, command } of flatten(tree)) {
    const add = (message: string) =>
      issues.push(`  ${path.join(" ")}: ${message}`);
    const line = commandLineOf(command);
    const { fields, positionals } = line;
    const byKey = new Map(fields.map((f) => [f.key, f]));

    if (!command.description?.trim()) add("Command has no description.");

    for (const field of fields) {
      if (!field.description?.trim())
        add(`Input field "${field.key}" has no .describe().`);
      if (Object.hasOwn(GLOBAL_FLAGS, field.key)) {
        add(
          `Input field "${field.key}" collides with the global ${field.flag} flag.`,
        );
      }
      const negated = fields.find(
        (other) =>
          other.kind === "boolean" &&
          `--no-${other.flag.slice(2)}` === field.flag,
      );
      if (negated)
        add(
          `Input field "${field.key}" is spelled ${field.flag}, which negates "${negated.key}".`,
        );
      if (looksLikeCredential(field.key))
        add(
          `Input field "${field.key}" looks like a credential; read it from env so it stays out of shell history and agent context.`,
        );
    }

    for (const variable of envFields(command)) {
      const name = variable.key;
      if (!variable.description?.trim())
        add(`Env variable "${name}" has no .describe().`);
      if (!ENV_NAME.test(name))
        add(`Env variable "${name}" is not UPPER_SNAKE_CASE.`);
      if (!acceptsStrings(command.env.shape[name]))
        add(
          `Env variable "${name}" rejects every string; use z.coerce or z.stringbool.`,
        );
      const earlier = envDescriptions.get(name);
      if (!earlier)
        envDescriptions.set(name, {
          description: variable.description,
          declaredIn: path.join(" "),
        });
      else if (earlier.description !== variable.description)
        add(
          `Env variable "${name}" is described differently in "${earlier.declaredIn}"; export one schema and reuse it.`,
        );
    }

    for (const [index, key] of positionals.entries()) {
      const field = byKey.get(key);
      if (positionals.indexOf(key) !== index) {
        add(`Positional "${key}" is listed more than once.`);
        continue;
      }
      if (!field) add(`Positional "${key}" is not an input field.`);
      else if (field.kind === "array" && index !== positionals.length - 1) {
        add(`Array positional "${key}" must be last.`);
      }
      const optional = positionals
        .slice(0, index)
        .find((earlier) => byKey.get(earlier)?.required === false);
      if (field?.required && optional) {
        add(
          `Optional positional "${optional}" comes before required "${key}", so "${key}" cannot be passed positionally alone.`,
        );
      }
    }

    for (const [index, example] of command.examples.entries()) {
      const result = command.input.safeParse(example.input);
      if (!result.success) {
        add(
          `Example ${index + 1} fails the input schema: ${firstIssue(result.error)}`,
        );
        continue;
      }
      const reparsed = roundTrip(
        line,
        command.input,
        example.input,
        path.join(" "),
      );
      if (reparsed)
        add(
          `Example ${index + 1} does not survive its command line: ${reparsed}`,
        );
    }
  }
  if (issues.length)
    throw new Error(["Invalid command definitions:", ...issues].join("\n"));
}
