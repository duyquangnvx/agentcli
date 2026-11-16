import type { z } from "zod";
import type { ExitCode } from "./errors.ts";
import type { CtxFetch } from "./fetch.ts";

export interface Context<E = z.output<NoEnv>> {
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  /** Only the variables the command declares in `env`, parsed. */
  readonly env: E;
  /** `fetch` that sends once under a deadline and fails what the server did not answer; see docs/adr/0004-the-rerun-is-the-retry.md. */
  readonly fetch: CtxFetch;
  /** A file to send as a `fetch` body or `FormData` part. A bad path fails before anything is sent. */
  openFile(path: string): Promise<File>;
}

export class Truncated<T, I> {
  readonly data: T;
  readonly next: I;

  constructor(data: T, next: I) {
    this.data = data;
    this.next = next;
  }
}

export interface ReadContext<I, E = z.output<NoEnv>> extends Context<E> {
  /** Return this instead of `data` when it holds only part of what matched; `next` is the input that fetches the rest. */
  truncated<T>(data: T, next: I): Truncated<T, I>;
}

export interface Example<I extends z.ZodObject> {
  description?: string;
  /** Type-checked against the input schema and rendered as a command line in help. */
  input: z.input<I>;
}

type NoEnv = z.ZodObject<Record<never, never>>;

export type Effect = "read" | "write" | "destructive";

export interface ErrorCodeDef {
  exit: Exclude<keyof typeof ExitCode, "ok">;
  description: string;
}

type Result<O extends z.ZodType> = z.input<O> | Promise<z.input<O>>;
type MaybeTruncated<O extends z.ZodType, I extends z.ZodObject> =
  | z.input<O>
  | Truncated<z.input<O>, z.input<I>>;

interface BaseDef<I extends z.ZodObject, O extends z.ZodType, E extends z.ZodObject> {
  /** One line: what the command does and when to use it. */
  description: string;
  /** Every key becomes a `--kebab-case` flag. `.describe()` each field. */
  input: I;
  /** When set, the result is validated and published in `--schema`. */
  output?: O;
  /** Environment variables the command reads; keys are the variable names. Checked before `run` or `plan`; secrets belong here, not in `input`. */
  env?: E;
  /** Input keys that may also be passed positionally, in order. */
  positionals?: (keyof z.input<I> & string)[];
  /** The Error Codes the command throws, each UPPER_SNAKE with its Exit Class; published in `--schema` and help. */
  errors?: Record<string, ErrorCodeDef>;
  examples: [Example<I>, ...Example<I>[]];
  /** Text shown to humans on a TTY. Agents always get JSON. */
  render?(data: z.output<O>): string;
}

export interface ReadDef<I extends z.ZodObject, O extends z.ZodType, E extends z.ZodObject = NoEnv>
  extends BaseDef<I, O, E> {
  effect?: "read";
  run(
    input: z.output<I>,
    ctx: ReadContext<z.input<I>, z.output<E>>,
  ): MaybeTruncated<O, I> | Promise<MaybeTruncated<O, I>>;
  plan?: never;
  apply?: never;
}

/** `destructive` also requires `--yes`. A dry run calls only `plan`; see docs/adr/0001-dry-run-via-plan-apply.md. */
export interface WriteDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  C,
  E extends z.ZodObject = NoEnv,
> extends BaseDef<I, O, E> {
  effect: "write" | "destructive";
  /** Read state and return everything `apply` will do, without changing anything. */
  plan(input: z.output<I>, ctx: Context<z.output<E>>): C | Promise<C>;
  apply(changes: C, ctx: Context<z.output<E>>): Result<O>;
  run?: never;
}

export type CommandDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  C = unknown,
  E extends z.ZodObject = NoEnv,
> = ReadDef<I, O, E> | WriteDef<I, O, C, E>;

export type Command<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
  C = unknown,
  E extends z.ZodObject = NoEnv,
> = CommandDef<I, O, C, E> & { readonly kind: "command" };

// biome-ignore lint/suspicious/noExplicitAny: commands are invariant in their type parameters, so a tree mixing commands needs `any`.
export type AnyCommand = Command<any, any, any, any>;

export const effectOf = (command: AnyCommand): Effect => command.effect ?? "read";

export const isRead = (
  command: AnyCommand,
  // biome-ignore lint/suspicious/noExplicitAny: the same invariance as AnyCommand.
): command is ReadDef<any, any, any> & { readonly kind: "command" } => effectOf(command) === "read";

/** Nested object of commands. Keys are the command names: `{ issue: { list } }` → `mycli issue list`. */
export interface CommandTree {
  readonly [name: string]: AnyCommand | CommandTree;
}

export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodUnknown,
  C = unknown,
  E extends z.ZodObject = NoEnv,
>(def: CommandDef<I, O, C, E>): Command<I, O, C, E> {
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
