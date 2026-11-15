import type { z } from "zod";

export interface Context {
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export class Truncated<T, I> {
  constructor(
    readonly data: T,
    readonly next: I,
  ) {}
}

export interface ReadContext<I> extends Context {
  /** Return this instead of `data` when it holds only part of what matched; `next` is the input that fetches the rest. */
  truncated<T>(data: T, next: I): Truncated<T, I>;
}

export interface Example<I extends z.ZodObject> {
  description?: string;
  /** Type-checked against the input schema and rendered as a command line in help. */
  input: z.input<I>;
}

export type Effect = "read" | "write" | "destructive";

type Result<O extends z.ZodType> = z.input<O> | Promise<z.input<O>>;
type MaybeTruncated<O extends z.ZodType, I extends z.ZodObject> =
  | z.input<O>
  | Truncated<z.input<O>, z.input<I>>;

interface BaseDef<I extends z.ZodObject, O extends z.ZodType> {
  /** One line: what the command does and when to use it. */
  description: string;
  /** Every key becomes a `--kebab-case` flag. `.describe()` each field. */
  input: I;
  /** When set, the result is validated and published in `--schema`. */
  output?: O;
  /** Input keys that may also be passed positionally, in order. */
  positionals?: (keyof z.input<I> & string)[];
  examples: [Example<I>, ...Example<I>[]];
  /** Text shown to humans on a TTY. Agents always get JSON. */
  render?(data: z.output<O>): string;
}

export interface ReadDef<I extends z.ZodObject, O extends z.ZodType>
  extends BaseDef<I, O> {
  effect?: "read";
  run(
    input: z.output<I>,
    ctx: ReadContext<z.input<I>>,
  ): MaybeTruncated<O, I> | Promise<MaybeTruncated<O, I>>;
  plan?: never;
  apply?: never;
}

/** `destructive` also requires `--yes`. A dry run calls only `plan`; see docs/adr/0001-dry-run-via-plan-apply.md. */
export interface WriteDef<I extends z.ZodObject, O extends z.ZodType, C>
  extends BaseDef<I, O> {
  effect: "write" | "destructive";
  /** Read state and return everything `apply` will do, without changing anything. */
  plan(input: z.output<I>, ctx: Context): C | Promise<C>;
  apply(changes: C, ctx: Context): Result<O>;
  run?: never;
}

export type CommandDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  C = unknown,
> = ReadDef<I, O> | WriteDef<I, O, C>;

export type Command<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
  C = unknown,
> = CommandDef<I, O, C> & { readonly kind: "command" };

// biome-ignore lint/suspicious/noExplicitAny: commands are invariant in their type parameters, so a tree mixing commands needs `any`.
export type AnyCommand = Command<any, any, any>;

export const effectOf = (command: AnyCommand): Effect =>
  command.effect ?? "read";

export const isRead = (
  command: AnyCommand,
  // biome-ignore lint/suspicious/noExplicitAny: the same invariance as AnyCommand.
): command is ReadDef<any, any> & { readonly kind: "command" } =>
  effectOf(command) === "read";

/** Nested object of commands. Keys are the command names: `{ issue: { list } }` → `mycli issue list`. */
export interface CommandTree {
  readonly [name: string]: AnyCommand | CommandTree;
}

export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodUnknown,
  C = unknown,
>(def: CommandDef<I, O, C>): Command<I, O, C> {
  return { ...def, kind: "command" };
}

export function isCommand(node: AnyCommand | CommandTree): node is AnyCommand {
  return (node as AnyCommand).kind === "command";
}

/** All leaf commands with their full path, depth-first in declaration order. */
export function flatten(
  tree: CommandTree,
  prefix: readonly string[] = [],
): { path: string[]; command: AnyCommand }[] {
  return Object.entries(tree).flatMap(([name, node]) =>
    isCommand(node)
      ? [{ path: [...prefix, name], command: node }]
      : flatten(node, [...prefix, name]),
  );
}
