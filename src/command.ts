import { z } from "zod";
import type { CliInfo } from "./cli-package.ts";
import type { ErrorCodeDef } from "./errors.ts";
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
  /** The CLI's name, version, and the Skills and docs its `package.json` declares. */
  readonly cli: CliInfo;
}

export class Page<T> {
  readonly items: T;
  readonly cursor: string;

  constructor(items: T, cursor: string) {
    this.items = items;
    this.cursor = cursor;
  }
}

export interface ListContext<E = z.output<NoEnv>> extends Context<E> {
  /** Return this instead of the items when more remain; `cursor` is what `--cursor` takes to continue. */
  page<T>(items: T, cursor: string): Page<T>;
}

export interface Example<I extends z.ZodObject> {
  description?: string;
  /** Type-checked against the input schema and rendered as a command line in help. */
  input: z.input<I>;
}

type NoEnv = z.ZodObject<Record<never, never>>;

export type Effect = "read" | "write" | "destructive";

type Result<O extends z.ZodType> = z.input<O> | Promise<z.input<O>>;
type MaybePage<O extends z.ZodType> = z.input<O> | Page<z.input<O>>;

interface BaseDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  E extends z.ZodObject,
  X extends z.ZodObject = I,
> {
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
  examples: [Example<X>, ...Example<X>[]];
  /** Text shown to humans on a TTY. Agents always get JSON. */
  render?(data: z.output<O>): string;
}

export interface ReadDef<I extends z.ZodObject, O extends z.ZodType, E extends z.ZodObject = NoEnv>
  extends BaseDef<I, O, E> {
  effect?: "read";
  list?: never;
  run(input: z.output<I>, ctx: Context<z.output<E>>): Result<O>;
  plan?: never;
  apply?: never;
}

interface ListShape {
  limit: z.ZodDefault<z.ZodNumber>;
  cursor: z.ZodOptional<z.ZodString>;
}

const listShape = (limit: number): ListShape => ({
  limit: z.number().int().min(1).default(limit).describe("The maximum number of items to return"),
  cursor: z
    .string()
    .optional()
    .describe("Where to continue, taken from a previous call's next.cursor"),
});

interface ListInput {
  limit: number;
  cursor?: string | undefined;
}

type ListInputSchema<I extends z.ZodObject> = z.ZodObject<
  I["shape"] & ListShape,
  I["_zod"]["config"]
>;

export const LIST_FIELDS: readonly (keyof ListInput)[] = ["limit", "cursor"];

/** A read command bounded by `--limit`, which the framework adds to its input along with `--cursor`. */
export interface ListDef<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodArray,
  E extends z.ZodObject = NoEnv,
> extends BaseDef<I, O, E, ListInputSchema<I>> {
  effect?: "read";
  list: { limit: number };
  output: O;
  run(
    input: z.output<I> & ListInput,
    ctx: ListContext<z.output<E>>,
  ): MaybePage<O> | Promise<MaybePage<O>>;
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
  list?: never;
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
> = ReadDef<I, O, E> | ListDef<I, O, E> | WriteDef<I, O, C, E>;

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
): command is (ReadDef<any, any, any> | ListDef<any, any, any>) & { readonly kind: "command" } =>
  effectOf(command) === "read";

const inputs = new WeakMap<AnyCommand, z.ZodObject>();

/** The input schema the command is called with: its own, plus `limit` and `cursor` on a List Command. */
export function inputOf(command: AnyCommand): z.ZodObject {
  const cached = inputs.get(command);
  if (cached) return cached;
  const input: z.ZodObject = command.list
    ? command.input.extend(listShape(command.list.limit))
    : command.input;
  inputs.set(command, input);
  return input;
}

/** Nested object of commands. Keys are the command names: `{ issue: { list } }` → `mycli issue list`. */
export interface CommandTree {
  readonly [name: string]: AnyCommand | CommandTree;
}

export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodArray,
  E extends z.ZodObject = NoEnv,
>(def: ListDef<I, O, E>): Command<I, O, unknown, E>;
export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodUnknown,
  C = unknown,
  E extends z.ZodObject = NoEnv,
>(def: ReadDef<I, O, E> | WriteDef<I, O, C, E>): Command<I, O, C, E>;
export function defineCommand(def: CommandDef<z.ZodObject, z.ZodType>): AnyCommand {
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
