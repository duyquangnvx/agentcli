import { z } from "zod";
import type { Command, CommandTree, Context, Example } from "./command.ts";
import { isCommand } from "./command.ts";
import type { ErrorCodes } from "./errors.ts";
import { type FieldSpec, fieldsFrom } from "./schema.ts";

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
  readonly shape: Shape;
  /** The input schema the command is called with. */
  readonly input: z.ZodObject;
  readonly fields: readonly FieldSpec[];
  readonly positionals: readonly string[];
  readonly errors: ErrorCodes;
  readonly examples: readonly Example<z.ZodObject>[];
  /** What the data is checked against; `z.unknown()` when the command declares no output. */
  readonly output: z.ZodType;
  readonly render: ((data: unknown) => string) | undefined;
}

export function compile(definition: Command, path: readonly string[]): Compiled {
  return {
    path,
    description: definition.description,
    shape: { kind: "read", run: definition.run },
    input: definition.input,
    fields: fieldsFrom(definition.input),
    positionals: definition.positionals ?? [],
    errors: definition.errors ?? {},
    examples: definition.examples,
    output: definition.output ?? z.unknown(),
    render: definition.render,
  };
}

/** Every command of the tree, compiled, depth-first in definition order. */
export function compileTree(tree: CommandTree, prefix: readonly string[] = []): Compiled[] {
  return Object.entries(tree).flatMap(([name, node]) =>
    isCommand(node) ? [compile(node, [...prefix, name])] : compileTree(node, [...prefix, name]),
  );
}
