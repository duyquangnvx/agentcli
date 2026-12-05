import type { z } from "zod";

import type { Clock } from "./clock.ts";
import type { CommandLineInput, Command } from "./command.ts";
import type { EnvOrigin } from "./env.ts";
import type { CliError, CliErrorOptions, ErrorCodes } from "./errors.ts";
import type { CtxFetch } from "./fetch.ts";
import type { RequirementFields } from "./internal/requirement-fields.ts";
import { type CallSurroundings, SURROUNDINGS } from "./internal/surroundings.ts";
import type { CliInfo } from "./package.ts";

export type NoErrors = Readonly<Record<never, never>>;

export type NoEnv = z.ZodObject<Record<never, never>>;

/** The parsed variables of an env schema, without the index signature an empty `z.object({})` has, so reading an undeclared one is a type error. */
export type EnvOf<E extends z.ZodObject> = {
  readonly [K in keyof z.output<E> as string extends K ? never : K]: z.output<E>[K];
};

/** The input of a schema as a caller writes it, without the index signature an empty `z.object({})` has. */
export type InputOf<N extends z.ZodObject> = {
  [K in keyof z.input<N> as string extends K ? never : K]: z.input<N>[K];
};

/** Names a `uses` key cannot take, since the Context already has a field by that name. */
export const RESERVED_KEYS = [
  "env",
  "log",
  "fetch",
  "openFile",
  "saveFile",
  "signal",
  "fail",
  "commandLine",
  "cli",
  "page",
  "resume",
  "again",
  "clock",
] as const;

type ReservedKey = (typeof RESERVED_KEYS)[number];

/** Rules out the reserved keys in a `uses` object; a tree's commands, whose keys are any string, are not checked. */
export type NotReserved<U extends Uses> = string extends keyof U
  ? unknown
  : { readonly [K in keyof U & ReservedKey]: never };

/** What a command does, as its `effect` declares it. */
export type Effect = "read" | "write" | "destructive";

/** The effects on which each of a Resource's input fields is shown required, by field. */
export type RequiredOn<K extends string = string> = { readonly [F in K]?: readonly Effect[] };

/** What a command may ask of a Resource: an object whose fields each hold a string or a list of strings, so help and `--schema` can show it. */
export type RequiresSchema = z.ZodObject<
  Readonly<Record<string, z.ZodType<RequirementFields[string]>>>
>;

export type NoRequires = undefined;

/** What a command asks of a Resource it uses, made by the Resource's `requiring`. */
export interface Requirement {
  readonly kind: "requirement";
  readonly resource: Resource;
  readonly value: unknown;
}

/** The `requiring` a Resource that declares `requires` has. */
export type Requiring<Q extends RequiresSchema | NoRequires> = Q extends RequiresSchema
  ? { requiring(value: z.input<Q>): Requirement }
  : unknown;

type RequirementOf<Q extends RequiresSchema | NoRequires> = Q extends RequiresSchema
  ? z.output<Q>
  : never;

/** What `create` gets besides the resources it uses. */
export interface ResourceContext<
  R extends ErrorCodes = NoErrors,
  V = EnvOf<NoEnv>,
  N = EnvOf<NoEnv>,
  Q = never,
> {
  /** The variables the resource declares in `env`, parsed. */
  readonly env: V;
  envFrom(name: string): EnvOrigin | undefined;
  readonly input: N;
  readonly effect: Effect;
  readonly requires: Q | undefined;
  /** Progress and diagnostics. Goes to stderr, never into the result. */
  log(message: string): void;
  /** `ctx.fetch`; read-only while the command's `plan` runs. */
  readonly fetch: CtxFetch;
  /** Aborted when the call is cancelled, by SIGINT or SIGTERM. */
  readonly signal: AbortSignal;
  /** What to read the time and sleep with: the clock `cli.run` was given, else the system clock. */
  readonly clock: Clock;
  /** The CLI's name, version, package folder and docs folder, as on a command's Context. */
  readonly cli: CliInfo;
  /** The error to throw for a failure the resource declares in `errors`. */
  fail(code: keyof R & string, message: string, options?: CliErrorOptions): CliError;
  commandLine<C extends Command>(command: C, input: CommandLineInput<C>): string;
  readonly [SURROUNDINGS]: CallSurroundings;
}

export interface DisposeContext {
  log(message: string): void;
  /** Aborted when the call's dispose grace runs out. */
  readonly signal: AbortSignal;
}

// Only a type: it carries a resource's value, joined env, joined errors and joined input, and is never set.
declare const carried: unique symbol;

/** A value commands share and must close, such as a client; see `defineResource`. */
export interface Resource<
  T = unknown,
  V = unknown,
  R extends ErrorCodes = ErrorCodes,
  P = unknown,
> {
  readonly kind: "resource";
  readonly env?: z.ZodObject | undefined;
  readonly input?: z.ZodObject | undefined;
  readonly requiredOn?: RequiredOn | undefined;
  readonly requires?: z.ZodObject | undefined;
  readonly errors?: ErrorCodes | undefined;
  readonly uses?: Uses | undefined;
  create(
    ctx: ResourceContext<
      ErrorCodes,
      Readonly<Record<string, unknown>>,
      Readonly<Record<string, unknown>>,
      unknown
    >,
  ): unknown;
  dispose?(value: T, ctx: DisposeContext): unknown;
  readonly [carried]?: {
    readonly value: T;
    readonly env: V;
    readonly errors: R;
    readonly input: P;
  };
}

/** The resources a command or resource lists, by the field each takes on its Context. */
export type Uses = Readonly<Record<string, Resource>>;

export type NoUses = Readonly<Record<never, never>>;

type Carried<X extends Resource> = NonNullable<X[typeof carried]>;

/** The value `create` returns. */
export type ValueOf<X extends Resource> = Carried<X>["value"];

type Intersection<U> = (U extends unknown ? (each: U) => void : never) extends (
  all: infer I,
) => void
  ? I
  : never;

/** The fields `uses` puts on a Context, typed from each `create`. */
export type UsedValues<U extends Uses> = string extends keyof U
  ? unknown
  : { readonly [K in keyof U]: ValueOf<U[K]> };

/** Every variable the used resources read, transitively. */
export type EnvOfUses<U extends Uses> = Intersection<
  { [K in keyof U]: Carried<U[K]>["env"] }[keyof U]
>;

/** Every Error Code the used resources declare, transitively. */
export type ErrorsOfUses<U extends Uses> = Intersection<
  { [K in keyof U]: Carried<U[K]>["errors"] }[keyof U]
>;

/** The input fields the used resources add to a command, transitively, as a caller writes them. */
export type InputOfUses<U extends Uses> = Intersection<
  { [K in keyof U]: Carried<U[K]>["input"] }[keyof U]
>;

export interface ResourceDef<
  T,
  R extends ErrorCodes,
  E extends z.ZodObject,
  U extends Uses,
  N extends z.ZodObject = NoEnv,
  Q extends RequiresSchema | NoRequires = NoRequires,
> {
  /** The environment variables `create` reads, joined into every command that uses the resource. */
  readonly env?: E;
  readonly input?: N;
  readonly requiredOn?: RequiredOn<keyof InputOf<N> & string>;
  readonly requires?: Q;
  /** The Error Codes the resource fails with, joined into every command that uses it. */
  readonly errors?: R;
  /** Other resources `create` needs, by the field each takes on its ctx. */
  readonly uses?: U & NotReserved<U>;
  /** Builds the value, once per call, before the command runs. */
  create(
    ctx: ResourceContext<R, EnvOf<E>, EnvOf<N>, RequirementOf<Q>> & UsedValues<U>,
  ): T | Promise<T>;
  /** Releases the value after the command ends, however it ended. */
  dispose?(value: T, ctx: DisposeContext): void | Promise<void>;
}

export function defineResource<
  T,
  R extends ErrorCodes = NoErrors,
  E extends z.ZodObject = NoEnv,
  U extends Uses = NoUses,
  N extends z.ZodObject = NoEnv,
  Q extends RequiresSchema | NoRequires = NoRequires,
>(
  def: ResourceDef<T, R, E, U, N, Q>,
): Resource<T, EnvOf<E> & EnvOfUses<U>, R & ErrorsOfUses<U>, InputOf<N> & InputOfUses<U>> &
  Requiring<Q>;
export function defineResource(
  def: ResourceDef<unknown, ErrorCodes, z.ZodObject, Uses, z.ZodObject, RequiresSchema>,
): Resource {
  if (def.requires === undefined) return { ...def, kind: "resource" };
  const resource: Resource & { requiring(value: unknown): Requirement } = {
    ...def,
    kind: "resource",
    requiring: (value) => ({ kind: "requirement", resource, value }),
  };
  return resource;
}

/** A resource swapped for a value in a test: neither `create` nor `dispose` runs. */
export interface Replacement {
  readonly resource: Resource;
  readonly value: unknown;
}

/** Replaces `resource` with `fake` in `cli.run`'s `resources`; `fake` is checked against `create`'s return type. */
export function replace<X extends Resource>(resource: X, fake: ValueOf<X>): Replacement {
  return { resource, value: fake };
}
