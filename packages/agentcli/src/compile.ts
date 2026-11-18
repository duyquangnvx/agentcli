import type { z } from "zod";
import type { Command, CommandTree, Context, Example } from "./command.ts";
import { isCommand } from "./command.ts";
import type { ErrorCodes } from "./errors.ts";
import { ANY_FIELD, type Selectable, selectableOf } from "./fields.ts";
import { type FieldSpec, fieldsFrom, toJsonSchema } from "./schema.ts";

/** Flags the framework owns. Input schemas may not use these keys. */
export const GLOBAL_FLAGS = {
  help: { takesValue: false, description: "Show help for the CLI or a command" },
  schema: { takesValue: false, description: "Print commands with input/output JSON Schema" },
  json: {
    takesValue: false,
    description: "Print JSON: data on stdout, errors on stderr (default when stdout is not a TTY)",
  },
  input: {
    takesValue: true,
    description: "Whole input as JSON from @file or - (stdin). Flags override it",
  },
  fields: {
    takesValue: true,
    description:
      "Comma-separated dot-paths to keep in the result, checked against the output schema (not checked in a dry run)",
  },
  version: { takesValue: false, description: "Print the version" },
} as const;

export type GlobalName = keyof typeof GLOBAL_FLAGS;

/** A global flag that takes a value, such as `--input @file.json`. */
export type OptionName = {
  [K in GlobalName]: (typeof GLOBAL_FLAGS)[K]["takesValue"] extends true ? K : never;
}[GlobalName];

export type SwitchName = Exclude<GlobalName, OptionName>;

interface ReadShape {
  readonly kind: "read";
  readonly run: (input: z.output<z.ZodObject>, ctx: Context<ErrorCodes>) => unknown;
}

/** How a call runs the command: one runner per kind. */
export type Shape = ReadShape;

/** A command with everything the framework adds to it, read by every other module. */
export interface Compiled {
  readonly path: readonly string[];
  readonly description: string;
  readonly effect: "read";
  readonly shape: Shape;
  /** The input schema the command is called with. */
  readonly input: z.ZodObject;
  readonly fields: readonly FieldSpec[];
  readonly positionals: readonly string[];
  readonly errors: ErrorCodes;
  readonly examples: readonly Example<z.ZodObject>[];
  /** What the data is checked against, when the command declares it. */
  readonly output: z.ZodType | undefined;
  /** The paths `--fields` can name in the result. */
  readonly selectable: Selectable;
  readonly render: ((data: unknown) => string) | undefined;
  /** The global flags the command takes besides its input. */
  readonly globals: readonly GlobalName[];
}

export function compile(definition: Command, path: readonly string[]): Compiled {
  return {
    path,
    description: definition.description,
    effect: "read",
    shape: { kind: "read", run: definition.run },
    input: definition.input,
    fields: fieldsFrom(definition.input),
    positionals: definition.positionals ?? [],
    errors: definition.errors ?? {},
    examples: definition.examples,
    output: definition.output,
    selectable: definition.output
      ? selectableOf(toJsonSchema(definition.output, "output"))
      : ANY_FIELD,
    render: definition.render,
    globals: ["help", "schema", "json", "input", "fields"],
  };
}

export interface CompiledTree {
  /** Every command, depth-first in definition order. */
  readonly commands: readonly Compiled[];
  /** The Compiled command of a definition, at its first path when the tree holds it twice. */
  of(definition: Command): Compiled | undefined;
}

function compileEntries(
  tree: CommandTree,
  prefix: readonly string[],
): (readonly [Command, Compiled])[] {
  return Object.entries(tree).flatMap(([name, node]) =>
    isCommand(node)
      ? [[node, compile(node, [...prefix, name])] as const]
      : compileEntries(node, [...prefix, name]),
  );
}

export function compileTree(tree: CommandTree): CompiledTree {
  const entries = compileEntries(tree, []);
  const byDefinition = new Map<Command, Compiled>();
  for (const [definition, compiled] of entries) {
    if (!byDefinition.has(definition)) byDefinition.set(definition, compiled);
  }
  return {
    commands: entries.map(([, compiled]) => compiled),
    of: (definition) => byDefinition.get(definition),
  };
}
