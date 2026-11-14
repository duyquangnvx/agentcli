import type { z } from "zod";

export interface Context {
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  env: Record<string, string | undefined>;
}

export interface Example<I extends z.ZodObject> {
  description?: string;
  /** Type-checked against the input schema and rendered as a command line in help. */
  input: z.input<I>;
}

export interface CommandDef<I extends z.ZodObject, O extends z.ZodType> {
  /** One line: what the command does and when to use it. */
  description: string;
  /** Every key becomes a `--kebab-case` flag. `.describe()` each field. */
  input: I;
  /** When set, the result is validated and published in `--schema`. */
  output?: O;
  /** Input keys that may also be passed positionally, in order. */
  positionals?: (keyof z.input<I> & string)[];
  examples?: Example<I>[];
  /** Deletes or irreversibly changes something. Requires `--yes`. */
  destructive?: boolean;
  run(input: z.output<I>, ctx: Context): z.input<O> | Promise<z.input<O>>;
  /** Text shown to humans on a TTY. Agents always get JSON. */
  render?(data: z.output<O>): string;
}

export type Command<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> = CommandDef<
  I,
  O
> & { readonly kind: "command" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCommand = Command<any, any>;

/** Nested object of commands. Keys are the command names: `{ issue: { list } }` → `mycli issue list`. */
export interface CommandTree {
  [name: string]: AnyCommand | CommandTree;
}

export function defineCommand<I extends z.ZodObject, O extends z.ZodType = z.ZodUnknown>(
  def: CommandDef<I, O>,
): Command<I, O> {
  return { ...def, kind: "command" };
}

export function isCommand(node: AnyCommand | CommandTree): node is AnyCommand {
  return (node as AnyCommand).kind === "command" && typeof (node as AnyCommand).run === "function";
}

/** All leaf commands with their full path, depth-first in declaration order. */
export function flatten(tree: CommandTree, prefix: string[] = []): { path: string[]; command: AnyCommand }[] {
  return Object.entries(tree).flatMap(([name, node]) =>
    isCommand(node) ? [{ path: [...prefix, name], command: node }] : flatten(node, [...prefix, name]),
  );
}
