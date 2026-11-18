import type { z } from "zod";
import type { CliError, CliErrorOptions, ErrorCodes } from "./errors.ts";
import type { CtxFetch } from "./fetch.ts";

type NoErrors = Readonly<Record<never, never>>;

type NoEnv = z.ZodObject<Record<never, never>>;

/** The parsed variables of an env schema, without the index signature an empty `z.object({})` has, so reading an undeclared one is a type error. */
export type EnvOf<E extends z.ZodObject> = {
  readonly [K in keyof z.output<E> as string extends K ? never : K]: z.output<E>[K];
};

export interface FailOptions<I extends z.ZodObject> extends CliErrorOptions {
  /** A call that helps, rendered into the hint as `Run: <command line>`. */
  readonly run?: { readonly command: Command<I>; readonly input: NoInfer<z.input<I>> };
}

export interface Context<R extends ErrorCodes = NoErrors, V = EnvOf<NoEnv>> {
  /** The variables the command declares in `env`, parsed. */
  readonly env: V;
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  /** `fetch`, sent once under a deadline; a failure the server did not answer fails the call as UNAVAILABLE or UNANSWERED. */
  readonly fetch: CtxFetch;
  /** The file at `path`, read only as `fetch` sends it; a path that is not a readable file fails the call. */
  openFile(path: string): Promise<File>;
  /** The error to throw for a failure the command declares in `errors`; its Exit Class comes from there. */
  fail<I extends z.ZodObject>(
    code: keyof R & string,
    message: string,
    options?: FailOptions<I>,
  ): CliError;
}

export interface Example<I extends z.ZodObject> {
  readonly description?: string;
  /** Type-checked against the input schema and rendered as a Command Line. */
  readonly input: z.input<I>;
}

type Result<O extends z.ZodType> = z.input<O> | Promise<z.input<O>>;

/** What a List Command returns when more items remain: the items and where to continue. */
export class Page<T> {
  readonly items: T;
  readonly cursor: string;

  constructor(items: T, cursor: string) {
    this.items = items;
    this.cursor = cursor;
  }
}

export interface ListContext<R extends ErrorCodes = NoErrors, V = EnvOf<NoEnv>>
  extends Context<R, V> {
  /** Return this instead of the items when more remain; `cursor` is what `--cursor` takes to continue. */
  page<T>(items: T, cursor: string): Page<T>;
}

/** The fields `list` adds to a List Command's input. */
export interface ListShape {
  readonly limit: z.ZodDefault<z.ZodNumber>;
  readonly cursor: z.ZodOptional<z.ZodString>;
}

/** `limit` and `cursor` as a List Command's `run` gets them. */
// biome-ignore lint/style/useConsistentTypeDefinitions: an interface has no implicit index signature, so `run`'s input would stop fitting a plain input record.
export type ListInput = {
  limit: number;
  cursor?: string | undefined;
};

/** A List Command's input as it is called: its own fields plus `limit` and `cursor`. */
export type ListInputSchema<I extends z.ZodObject> = z.ZodObject<
  I["shape"] & ListShape,
  I["_zod"]["config"]
>;

type MaybePage<O extends z.ZodType> = z.input<O> | Page<z.input<O>>;

interface BaseDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  X extends z.ZodObject = I,
> {
  /** One line: what the command does and when to use it. */
  readonly description: string;
  /** Every key becomes a `--kebab-case` flag. `.describe()` each field. */
  readonly input: I;
  /** When set, the result is checked against it. */
  readonly output?: O;
  /** Input keys that may also be passed positionally, in order. */
  readonly positionals?: readonly (keyof z.input<I> & string)[];
  /** The Error Codes the command fails with, each UPPER_SNAKE with its Exit Class. */
  readonly errors?: R;
  /** The environment variables the command reads, each UPPER_SNAKE and `.describe()`d; checked before it runs. */
  readonly env?: E;
  readonly examples: readonly [Example<X>, ...Example<X>[]];
  /** Text shown to a person on a TTY. Piped output is always JSON. */
  render?(data: z.output<O>): string;
}

/** The input fields a Target can name: required and not nullable. `createCli` also rules out object and JSON fields. */
export type TargetOf<I extends z.ZodObject> = {
  [K in keyof z.input<I>]-?: undefined extends z.input<I>[K]
    ? never
    : null extends z.input<I>[K]
      ? never
      : K;
}[keyof z.input<I>] &
  string;

export interface ReadDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
> extends BaseDef<I, O, R, E> {
  readonly effect?: "read";
  readonly list?: never;
  readonly target?: never;
  run(input: z.output<I>, ctx: Context<R, EnvOf<E>>): Result<O>;
}

/** A read command bounded by `--limit`, which the framework adds to its input with `--cursor`. */
export interface ListDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
> extends BaseDef<I, O, R, E, ListInputSchema<I>> {
  readonly effect?: "read";
  /** `limit` is the default of `--limit`, the most items one call returns. */
  readonly list: { readonly limit: number };
  readonly target?: never;
  readonly output: O;
  run(
    input: z.output<I> & ListInput,
    ctx: ListContext<R, EnvOf<E>>,
  ): MaybePage<O> | Promise<MaybePage<O>>;
}

/** A command that changes state: `plan` reads and returns the changes, `apply` makes them; a dry run calls only `plan`. */
interface ChangeDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  C,
> extends BaseDef<I, O, R, E> {
  readonly list?: never;
  readonly output: O;
  readonly run?: never;
  /** Reads state and returns everything `apply` will do, without changing anything. */
  plan(input: z.output<I>, ctx: Context<R, EnvOf<E>>): C | Promise<C>;
  /** Makes the changes `plan` returned. A property, not a method, so its parameter is checked strictly against them. */
  readonly apply: (changes: NoInfer<C>, ctx: Context<R, EnvOf<E>>) => Result<O>;
}

export type ChangeEffect = "write" | "destructive";

/** A `write` or `destructive` command. `target` names the input field it changes: required when destructive, where `--confirm` must repeat it, and only published on a write command. */
export type WriteDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  C,
  F extends ChangeEffect = ChangeEffect,
> = ChangeDef<I, O, R, E, C> & EffectOf<I, F>;

/** Distributes over `F`, so an effect that may be destructive must name its target. */
type EffectOf<I extends z.ZodObject, F extends ChangeEffect> = F extends "destructive"
  ? { readonly effect: F; readonly target: TargetOf<I> }
  : { readonly effect: F; readonly target?: TargetOf<I> };

/** A write or destructive command as a tree holds it, whatever its changes: a method's parameter is bivariant, so every one fits. */
interface ChangeCommand<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  F extends ChangeEffect,
> extends Omit<ChangeDef<I, O, R, E, unknown>, "apply"> {
  readonly effect: F;
  readonly target?: string;
  apply(changes: unknown, ctx: Context<R, EnvOf<E>>): Result<O>;
}

export type Command<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
  R extends ErrorCodes = ErrorCodes,
  E extends z.ZodObject = z.ZodObject,
> = (
  | ReadDef<I, O, R, E>
  | ListDef<I, O, R, E>
  | ChangeCommand<I, O, R, E, "write">
  | ChangeCommand<I, O, R, E, "destructive">
) & {
  readonly kind: "command";
};

/** Nested object of commands. Keys are the command names: `{ issue: { list } }` → `mycli issue list`. */
export interface CommandTree {
  readonly [name: string]: Command | CommandTree;
}

export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType,
  C,
  F extends ChangeEffect,
  R extends ErrorCodes = NoErrors,
  E extends z.ZodObject = NoEnv,
>(def: WriteDef<I, O, R, E, C, F>): WriteDef<I, O, R, E, C, F> & { readonly kind: "command" };
export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodArray,
  R extends ErrorCodes = NoErrors,
  E extends z.ZodObject = NoEnv,
>(def: ListDef<I, O, R, E>): ListDef<I, O, R, E> & { readonly kind: "command" };
export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodUnknown,
  R extends ErrorCodes = NoErrors,
  E extends z.ZodObject = NoEnv,
>(def: ReadDef<I, O, R, E>): ReadDef<I, O, R, E> & { readonly kind: "command" };
export function defineCommand(
  def:
    | ReadDef<z.ZodObject, z.ZodType, ErrorCodes, z.ZodObject>
    | ListDef<z.ZodObject, z.ZodType, ErrorCodes, z.ZodObject>
    | ChangeCommand<z.ZodObject, z.ZodType, ErrorCodes, z.ZodObject, ChangeEffect>,
): Command {
  return { ...def, kind: "command" };
}

export function isCommand(node: Command | CommandTree): node is Command {
  return node.kind === "command";
}
