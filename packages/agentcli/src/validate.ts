import type { z } from "zod";
import { GLOBAL_FLAGS, parse, render } from "./command-line.ts";
import type { Compiled } from "./compile.ts";
import { CliError, FRAMEWORK_ERRORS } from "./errors.ts";
import type { FieldSpec } from "./schema.ts";

const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;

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

const firstIssue = (error: z.ZodError): string => {
  const first = error.issues[0];
  return `${first?.path.join(".")}: ${first?.message}`;
};

/** Why a command is not callable or not self-explanatory to an agent reading only its help, one line each. */
export function commandIssues(commands: readonly Compiled[]): string[] {
  return commands.flatMap((command) => {
    const label = command.path.join(" ");
    return [
      ...(command.definition.description?.trim() ? [] : ["Command has no description."]),
      ...fieldIssues(command.fields),
      ...errorCodeIssues(command),
      ...positionalIssues(command.fields, command.positionals),
      ...exampleIssues(command, label),
    ].map((issue) => `${label}: ${issue}`);
  });
}

function fieldIssues(fields: readonly FieldSpec[]): string[] {
  return fields.flatMap((field) => {
    const negated = fields.find(
      (other) => other.kind === "boolean" && `--no-${other.flag.slice(2)}` === field.flag,
    );
    return [
      ...(field.description?.trim() ? [] : [`Input field "${field.key}" has no .describe().`]),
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
    ...(Object.hasOwn(FRAMEWORK_ERRORS, code)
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

/** Why `input` does not come back from its own Command Line, or undefined when it does. */
function roundTrip(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  let values: Readonly<Record<string, unknown>>;
  try {
    values = parse(command, render(command, input), label).values;
  } catch (error) {
    if (error instanceof CliError) return error.message;
    throw error;
  }
  const result = command.input.safeParse(values);
  if (!result.success) return firstIssue(result.error);
  const back = JSON.stringify(result.data);
  return back === JSON.stringify(command.input.parse(input))
    ? undefined
    : `it parses back as ${back}`;
}

function exampleIssues(command: Compiled, label: string): string[] {
  return command.definition.examples.flatMap((example, index) => {
    const result = command.input.safeParse(example.input);
    if (!result.success) {
      return [`Example ${index + 1} fails the input schema: ${firstIssue(result.error)}`];
    }
    const broken = roundTrip(command, example.input, label);
    return broken ? [`Example ${index + 1} does not survive its command line: ${broken}`] : [];
  });
}
