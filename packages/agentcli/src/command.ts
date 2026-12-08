import type { z } from "zod";

import type { Clock } from "./clock.ts";
import type { CliError, CliErrorOptions, ErrorCodes } from "./errors.ts";
import type { CtxFetch } from "./fetch.ts";
import type { SaveFileContext } from "./output-file.ts";
import type { CliInfo } from "./package.ts";
import type {
  EnvOf,
  EnvOfUses,
  ErrorsOfUses,
  InputOf,
  InputOfUses,
  NoEnv,
  NoErrors,
  NotReserved,
  NoUses,
  UsedValues,
  Requirement,
  Uses,
} from "./resource.ts";

/** The input a caller writes to call `C`: its own fields and those of every resource it uses. */
export type CommandLineInput<C extends Command> = InputOf<C["input"]> &
  (C extends { readonly uses?: infer U extends Uses } ? InputOfUses<U> : unknown);

export interface Context<R extends ErrorCodes = NoErrors, V = EnvOf<NoEnv>> {
  /** The variables the command declares in `env`, parsed. */
  readonly env: V;
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  /** `fetch`, sent once under a deadline; a failure the server did not answer fails the call as UNAVAILABLE or UNANSWERED. */
  readonly fetch: CtxFetch;
  /** The file at `path`, read only as `fetch` sends it; a path that is not a readable file fails the call. */
  openFile(path: string): Promise<File>;
  /** Aborted when the call is cancelled, by SIGINT or SIGTERM; `fetch` already follows it. */
  readonly signal: AbortSignal;
  /** The CLI's name, version, package folder and docs folder. */
  readonly cli: CliInfo;
  /** What to read the time and sleep with: the clock `cli.run` was given, else the system clock. */
  readonly clock: Clock;
  /** The error to throw for a failure the command declares in `errors`; its Exit Class comes from there. */
  fail(code: keyof R & string, message: string, options?: CliErrorOptions): CliError;
  /**
   * The Command Line that calls `command`, a command of this CLI, with `input`, checked to parse back to it; a destructive one is offered as its dry run.
   * An input that does not survive its Command Line, or a command outside the CLI, throws `OUTPUT_INVALID`.
   */
  commandLine<C extends Command>(command: C, input: CommandLineInput<C>): string;
}

type WithoutEmptyIndex<T> = {
  [K in keyof T as string extends K ? (T[K] extends never ? never : K) : K]: T[K];
};

type ExampleInput<I extends z.ZodObject, N> = [keyof N] extends [never]
  ? z.input<I>
  : WithoutEmptyIndex<z.input<I>> & N;

export interface Example<I extends z.ZodObject, N = unknown> {
  readonly description?: string;
  /** Type-checked against the input schema and `N`, the used resources' input, and rendered as a Command Line. */
  readonly input: ExampleInput<I, N>;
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

export interface ListContext<R extends ErrorCodes = NoErrors, V = EnvOf<NoEnv>> extends Context<
  R,
  V
> {
  /** Return this instead of the items when more remain; `cursor` is what `--cursor` takes to continue. */
  page<T>(items: T, cursor: string): Page<T>;
}

/** The fields `list` adds to a List Command's input. */
export interface ListShape {
  readonly limit: z.ZodDefault<z.ZodNumber>;
  readonly cursor: z.ZodOptional<z.ZodString>;
}

/** `limit` and `cursor` as a List Command's `run` gets them. */
// oxlint-disable-next-line typescript/consistent-type-definitions -- an interface has no implicit index signature, so `run`'s input would stop fitting a plain input record.
export type ListInput = {
  limit: number;
  cursor?: string | undefined;
};

/** A List Command's input as it is called: its own fields plus `limit` and `cursor`. */
type ListInputSchema<I extends z.ZodObject> = z.ZodObject<
  I["shape"] & ListShape,
  I["_zod"]["config"]
>;

type SavesOf<W extends boolean> = [W] extends [true] ? SaveFileContext : unknown;

/** The Context of a command that declares errors `R`, env `E`, uses `U` and `savesFiles` `W`: the resources' errors and env joined in. */
type ContextOf<
  R extends ErrorCodes,
  E extends z.ZodObject,
  U extends Uses,
  W extends boolean = false,
> = Context<R & ErrorsOfUses<U>, EnvOf<E> & EnvOfUses<U>> & UsedValues<U> & SavesOf<W>;

type ListContextOf<
  R extends ErrorCodes,
  E extends z.ZodObject,
  U extends Uses,
  W extends boolean,
> = ListContext<R & ErrorsOfUses<U>, EnvOf<E> & EnvOfUses<U>> & UsedValues<U> & SavesOf<W>;

/** The field a Job Command adds to its input. */
export interface JobShape {
  readonly wait: z.ZodDefault<z.ZodNumber>;
}

/** What a write job's `apply` returns: the status command's input, whose checks the call continues with. Only `ctx.resume` makes one. */
export class Resume<S extends z.ZodObject = z.ZodObject> {
  // A private member makes the class nominal: a look-alike object is not a Resume.
  declare private readonly status: S;
  readonly input: Readonly<Record<string, unknown>>;

  constructor(input: Readonly<Record<string, unknown>>) {
    this.input = input;
  }
}

/**
 * A read command, as a write job names its status command in `job.resume`. That it is a read job is checked by
 * `createCli`: `done` is a callback TypeScript types from context, so whether a definition has `job` cannot be inferred.
 */
interface StatusCommand<SI extends z.ZodObject> {
  readonly kind: "command";
  readonly input: SI;
  readonly effect?: "read";
  readonly list?: never;
}

/** What only a write job's `apply` gets: `resume`, which hands the job to its status command. */
export interface ResumeContext<SI extends z.ZodObject> {
  /** Return this from `apply`: the status command's input for the job `apply` started. */
  resume(input: NoInfer<z.input<SI>>): Resume<SI>;
}

type MaybePage<O extends z.ZodType> = z.input<O> | Page<z.input<O>>;

/** What a write command's `apply` returns when the change is still waiting: data checked against `output`, and the same call as `next`. Only `ctx.again` makes one. */
export class Again<O extends z.ZodType = z.ZodType> {
  // A private member makes the class nominal: a look-alike object is not an Again.
  declare private readonly output: O;
  readonly data: unknown;

  constructor(data: unknown) {
    this.data = data;
  }
}

/** What only `apply` of a write command that is not a job gets: `again`, which ends the call asking the caller to repeat it. */
export interface AgainContext<O extends z.ZodType> {
  /** Return this from `apply` when the change is still waiting: `output` is the data, and `next` repeats the call. */
  again(output: NoInfer<z.input<O>>): Again<O>;
}

type MaybeAgain<O extends z.ZodType> = z.input<O> | Again<O>;

/** What only `apply` of a change that declares `applied` gets: `applied` reports what the call changed so far, replacing the last report, and a failure that ends the call carries it. */
export interface AppliedContext<A extends z.ZodType> {
  applied(value: NoInfer<z.input<A>>): void;
}

type HasApplied<A extends z.ZodType> = [A] extends [never] ? false : true;

interface BaseDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  U extends Uses,
  X extends z.ZodObject = I,
> {
  /** One line of at most 80 characters, shown wherever commands are listed. */
  readonly summary: string;
  readonly description?: string;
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
  /** The resources the command needs, each put on its ctx under its key. */
  readonly uses?: U & NotReserved<U>;
  readonly requires?: readonly Requirement[];
  readonly examples?: readonly Example<X, InputOfUses<U>>[];
  /** Text shown to a person on a TTY. Piped output is always JSON. */
  render?(data: z.output<O>): string;
}

interface SavesFiles<W extends boolean> {
  readonly savesFiles?: W;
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

/** What makes a read command a read job: `done` says whether a status `run` returned is final. */
interface JobDone<O extends z.ZodType> {
  done(status: z.output<O>): boolean;
}

export interface ReadDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  U extends Uses = NoUses,
  W extends boolean = false,
>
  extends BaseDef<I, O, R, E, U>, SavesFiles<W> {
  readonly effect?: "read";
  readonly list?: never;
  readonly target?: never;
  readonly applied?: never;
  /**
   * Makes the command a read job: `run` is one check that returns the job's status, and the framework calls it
   * again with backoff, under `--wait`, until `done` says the status is final. A read job declares `output`.
   */
  readonly job?: JobDone<O>;
  run(input: z.output<I>, ctx: ContextOf<R, E, U, W>): Result<O>;
}

/** A read command bounded by `--limit`, which the framework adds to its input with `--cursor`. */
export interface ListDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  U extends Uses = NoUses,
  W extends boolean = false,
>
  extends BaseDef<I, O, R, E, U, ListInputSchema<I>>, SavesFiles<W> {
  readonly effect?: "read";
  /** `limit` is the default of `--limit`, the most items one call returns. */
  readonly list: { readonly limit: number };
  readonly target?: never;
  readonly applied?: never;
  readonly job?: never;
  readonly output: O;
  run(
    input: z.output<I> & ListInput,
    ctx: ListContextOf<R, E, U, W>,
  ): MaybePage<O> | Promise<MaybePage<O>>;
}

/** A command that changes state: `plan` reads and returns the changes, `apply` makes them; a dry run calls only `plan`. */
interface ChangeBase<
  I extends z.ZodObject,
  R extends ErrorCodes,
  E extends z.ZodObject,
  C,
  U extends Uses,
  W extends boolean,
>
  extends Omit<BaseDef<I, z.ZodType, R, E, U>, "output" | "render">, SavesFiles<W> {
  readonly list?: never;
  readonly run?: never;
  /** Reads state and returns everything `apply` will do, without changing anything. */
  plan(input: z.output<I>, ctx: ContextOf<R, E, U, W>): C | Promise<C>;
}

/** Whether a change is a write job, by its status command's input `S`: `never` for a command that is not a job. */
type IsJob<S extends z.ZodObject> = [S] extends [never] ? false : true;

/**
 * What a change returns: data checked against `output`, or, given `job.resume`, a job started, whose status
 * command's checks the call continues with, so its output is the status command's.
 */
type ChangeResult<O extends z.ZodType, S extends z.ZodObject, A extends z.ZodType> =
  IsJob<S> extends true
    ? {
        /** `resume` is the read job that reports on the job `apply` starts. */
        readonly job: { readonly resume: StatusCommand<S> };
        readonly output?: never;
        readonly render?: never;
        readonly applied?: never;
      }
    : {
        readonly job?: never;
        readonly output: O;
        readonly applied?: A;
        /** Text shown to a person on a TTY. Piped output is always JSON. */
        render?(data: z.output<O>): string;
      };

/** Whether a change's `apply` gets `ctx.again`: a write command that is not a job. */
type CanAgain<F extends ChangeEffect, S extends z.ZodObject> =
  IsJob<S> extends true ? false : [F] extends ["write"] ? true : false;

/**
 * `apply` of a change: makes the changes `plan` returned; a write job's starts the job and returns `ctx.resume` for
 * it, and a write command's may return `ctx.again` while the change is still waiting.
 */
interface Apply<
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  C,
  U extends Uses,
  S extends z.ZodObject,
  F extends ChangeEffect,
  W extends boolean,
  A extends z.ZodType,
> {
  /** A property, not a method, so its parameter is checked strictly against `plan`'s changes. */
  readonly apply: (
    changes: NoInfer<C>,
    ctx: ContextOf<R, E, U, W> &
      (IsJob<S> extends true
        ? ResumeContext<S>
        : (CanAgain<F, S> extends true ? AgainContext<O> : unknown) &
            (HasApplied<A> extends true ? AppliedContext<A> : unknown)),
  ) => IsJob<S> extends true
    ? Resume<S> | Promise<Resume<S>>
    : CanAgain<F, S> extends true
      ? MaybeAgain<O> | Promise<MaybeAgain<O>>
      : Result<O>;
}

export type ChangeEffect = "write" | "destructive";

/**
 * A `write` or `destructive` command. `target` names the input field it changes: required when destructive, where
 * `--confirm` must repeat it, and only published on a write command. `S` is the status command's input of a write
 * job, which declares `job: { resume }` in place of `output`; `never` for a command that is not a job.
 */
export type WriteDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  R extends ErrorCodes,
  E extends z.ZodObject,
  C,
  F extends ChangeEffect = ChangeEffect,
  U extends Uses = NoUses,
  S extends z.ZodObject = never,
  W extends boolean = false,
  A extends z.ZodType = never,
> = ChangeBase<I, R, E, C, U, W> &
  Apply<O, R, E, C, U, S, F, W, A> &
  ChangeResult<O, S, A> &
  EffectOf<I, F>;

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
  U extends Uses,
> extends ChangeBase<I, R, E, unknown, U, boolean> {
  readonly effect: F;
  readonly target?: string;
  readonly job?: never;
  readonly output: O;
  readonly applied?: z.ZodType;
  render?(data: z.output<O>): string;
  apply(changes: unknown, ctx: ContextOf<R, E, U>): MaybeAgain<O> | Promise<MaybeAgain<O>>;
}

/** A write job as a tree holds it, whatever its changes and status command. */
interface StartCommand<
  I extends z.ZodObject,
  R extends ErrorCodes,
  E extends z.ZodObject,
  F extends ChangeEffect,
  U extends Uses,
> extends ChangeBase<I, R, E, unknown, U, boolean> {
  readonly effect: F;
  readonly target?: string;
  readonly job: { readonly resume: StatusCommand<z.ZodObject> };
  readonly output?: never;
  readonly render?: never;
  readonly applied?: never;
  apply(
    changes: unknown,
    ctx: ContextOf<R, E, U> & ResumeContext<z.ZodObject>,
  ): Resume | Promise<Resume>;
}

export type Command<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
  R extends ErrorCodes = ErrorCodes,
  E extends z.ZodObject = z.ZodObject,
  U extends Uses = Uses,
> = (
  | ReadDef<I, O, R, E, U, boolean>
  | ListDef<I, O, R, E, U, boolean>
  | ChangeCommand<I, O, R, E, "write", U>
  | ChangeCommand<I, O, R, E, "destructive", U>
  | StartCommand<I, R, E, "write", U>
  | StartCommand<I, R, E, "destructive", U>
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
  U extends Uses = NoUses,
  S extends z.ZodObject = never,
  W extends boolean = false,
  A extends z.ZodType = never,
>(
  def: WriteDef<I, O, R, E, C, F, U, S, W, A>,
  // NoInfer: `S` would otherwise be inferred from a tree's write jobs where the result is placed, making every write a job.
): WriteDef<I, O, R, E, C, F, U, NoInfer<S>, NoInfer<W>, NoInfer<A>> & { readonly kind: "command" };
export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodArray,
  R extends ErrorCodes = NoErrors,
  E extends z.ZodObject = NoEnv,
  U extends Uses = NoUses,
  W extends boolean = false,
>(
  def: ListDef<I, O, R, E, U, W>,
): ListDef<I, O, R, E, U, NoInfer<W>> & { readonly kind: "command" };
export function defineCommand<
  I extends z.ZodObject,
  O extends z.ZodType = z.ZodUnknown,
  R extends ErrorCodes = NoErrors,
  E extends z.ZodObject = NoEnv,
  U extends Uses = NoUses,
  W extends boolean = false,
>(
  def: ReadDef<I, O, R, E, U, W>,
): ReadDef<I, O, R, E, U, NoInfer<W>> & { readonly kind: "command" };
export function defineCommand(
  def:
    | ReadDef<z.ZodObject, z.ZodType, ErrorCodes, z.ZodObject, Uses, boolean>
    | ListDef<z.ZodObject, z.ZodType, ErrorCodes, z.ZodObject, Uses, boolean>
    | ChangeCommand<z.ZodObject, z.ZodType, ErrorCodes, z.ZodObject, ChangeEffect, Uses>
    | StartCommand<z.ZodObject, ErrorCodes, z.ZodObject, ChangeEffect, Uses>,
): Command {
  return { ...def, kind: "command" };
}

export function isCommand(node: Command | CommandTree): node is Command {
  return node.kind === "command";
}
