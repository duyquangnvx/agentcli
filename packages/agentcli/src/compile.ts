import type { z } from "zod";
import type { AnyCommand, CommandTree } from "./command.ts";
import { isCommand } from "./command.ts";
import type { ErrorCodes } from "./errors.ts";
import { type FieldSpec, fieldsFrom } from "./schema.ts";

interface ReadShape {
  readonly kind: "read";
}

/** How a call runs the command: one runner per kind. */
export type Shape = ReadShape;

/** A command with everything the framework adds to it, read by every other module. */
export interface Compiled {
  readonly path: readonly string[];
  readonly definition: AnyCommand;
  readonly shape: Shape;
  /** The input schema the command is called with. */
  readonly input: z.ZodObject;
  readonly fields: readonly FieldSpec[];
  readonly positionals: readonly string[];
  readonly errors: ErrorCodes;
}

export function compile(definition: AnyCommand, path: readonly string[]): Compiled {
  return {
    path,
    definition,
    shape: { kind: "read" },
    input: definition.input,
    fields: fieldsFrom(definition.input),
    positionals: definition.positionals ?? [],
    errors: definition.errors ?? {},
  };
}

/** Every command of the tree, compiled, depth-first in definition order. */
export function compileTree(tree: CommandTree, prefix: readonly string[] = []): Compiled[] {
  return Object.entries(tree).flatMap(([name, node]) =>
    isCommand(node) ? [compile(node, [...prefix, name])] : compileTree(node, [...prefix, name]),
  );
}
