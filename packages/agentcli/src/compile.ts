import { z } from "zod";

import type {
  AgainContext,
  AppliedContext,
  ChangeEffect,
  Command,
  CommandTree,
  Context,
  Example,
  JobShape,
  ListContext,
  ListInput,
  Resume,
  ResumeContext,
} from "./command.ts";
import { isCommand } from "./command.ts";
import type { ErrorCodeDef, ErrorCodes, FrameworkCode } from "./errors.ts";
import { EXPORT, exportShape, listShape, OUTPUT_DIR_HINT, strayOutputDir } from "./export.ts";
import { ANY_FIELD, type Selectable, selectableOf } from "./fields.ts";
import { isRecord } from "./internal/guards.ts";
import type { RequirementFields } from "./internal/requirement-fields.ts";
import { DEFAULT_WAIT_S, MAX_WAIT_S } from "./job.ts";
import { OUTPUT_DIR, OutputDirEnv, outputDirShape, outputFileIdIssues } from "./output-file.ts";
import { statedRequirements } from "./requirement.ts";
import {
  type DisposeContext,
  type Effect,
  RESERVED_KEYS,
  type Resource,
  type ResourceContext,
  type Uses,
} from "./resource.ts";
import { type FieldSpec, fieldsFrom, toJsonSchema } from "./schema.ts";
import { fieldSchema } from "./shape.ts";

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
  dryRun: {
    takesValue: false,
    description: "Print what would change and the call that makes it, without changing anything",
  },
  version: { takesValue: false, description: "Print the version and the docs folder" },
} as const;

export type GlobalName = keyof typeof GLOBAL_FLAGS;

/** A global flag that takes a value, such as `--input @file.json`. */
export type OptionName = {
  [K in GlobalName]: (typeof GLOBAL_FLAGS)[K]["takesValue"] extends true ? K : never;
}[GlobalName];

export type SwitchName = Exclude<GlobalName, OptionName>;

/** A global flag a command does not take, failing with its own error instead of UNKNOWN_FLAG. */
export interface Refusal {
  readonly flag: SwitchName;
  readonly code: FrameworkCode;
  /** Follows the command's label: `"todo list" <reason>.` */
  readonly reason: string;
  readonly hint: string;
}

const NO_DRY_RUN: Refusal = {
  flag: "dryRun",
  code: "DRY_RUN_UNSUPPORTED",
  reason: "only reads, so it has no dry run",
  hint: "Run it without --dry-run; it changes nothing.",
};

interface ReadShape {
  readonly kind: "read";
  readonly run: (input: z.output<z.ZodObject>, ctx: Context<ErrorCodes, EnvValues>) => unknown;
}

interface ListRunShape {
  readonly kind: "list";
  /** The default of `--limit`. */
  readonly limit: number;
  readonly run: (
    input: z.output<z.ZodObject> & ListInput,
    ctx: ListContext<ErrorCodes, EnvValues>,
  ) => unknown;
}

interface WriteShape {
  readonly kind: "write";
  readonly plan: (input: z.output<z.ZodObject>, ctx: Context<ErrorCodes, EnvValues>) => unknown;
  /** Gets `again` only on a write command; a destructive one's Context has no such field. */
  readonly apply: (
    changes: unknown,
    ctx: Context<ErrorCodes, EnvValues> &
      Partial<AgainContext<z.ZodType>> &
      Partial<AppliedContext<z.ZodType>>,
  ) => unknown;
  readonly applied: z.ZodType | undefined;
}

interface ReadJobShape {
  readonly kind: "readJob";
  readonly done: (status: unknown) => boolean;
  readonly run: ReadShape["run"];
}

interface WriteJobShape {
  readonly kind: "writeJob";
  readonly plan: WriteShape["plan"];
  readonly apply: (
    changes: unknown,
    ctx: Context<ErrorCodes, EnvValues> & ResumeContext<z.ZodObject>,
  ) => Resume | Promise<Resume>;
  /** The read job that reports on the job `apply` starts. */
  readonly resume: Compiled;
}

export type EnvValues = Readonly<Record<string, unknown>>;

/** The environment a command reads, joined from every declaration it takes part in. */
export interface CompiledEnv {
  /** Parsed one by one, so a refinement across one declaration's variables keeps working. */
  readonly schemas: readonly z.ZodObject[];
  /** Every variable, once. */
  readonly variables: readonly FieldSpec[];
}

/** How a call runs the command: one runner per kind. */
export type Shape = ReadShape | ListRunShape | ReadJobShape | WriteShape | WriteJobShape;

/** The field the framework adds to a Job Command's input: how long the call waits for the job. */
export const WAIT = "wait";

/** An input field, and who adds it: the command's author, the framework, as `list` adds `limit` and `cursor`, or a resource the command uses. */
export interface InputField extends FieldSpec {
  readonly shownRequired: boolean;
  readonly owner: "author" | "framework" | "resource";
}

export type { Effect } from "./resource.ts";

/** The field the framework adds to a destructive command's input, repeating its Target. */
export const CONFIRM = "confirm";

/** What a destructive command's `--confirm` repeats: its Target's input field. */
export interface Confirm {
  readonly target: FieldSpec;
}

/** How `--confirm` is written with the Target's flag spelling, never a value: `--confirm <id>`. */
export const confirmForm = (target: FieldSpec): string => `--confirm <${target.flag.slice(2)}>`;

/** A resource's field on a Context, and the resource that fills it. */
export type Used = readonly [key: string, resource: Resource];

/** A resource with what the framework needs to create and dispose it. */
export interface CompiledResource {
  /** Who it is: replacements and shared instances are keyed by it. */
  readonly resource: Resource;
  /** The `uses` key that first reached it, naming it in logs. */
  readonly name: string;
  readonly env: z.ZodObject | undefined;
  readonly input: z.ZodObject | undefined;
  readonly uses: readonly Used[];
  readonly requires: RequirementFields | undefined;
  readonly create: (ctx: ResourceContext<ErrorCodes, EnvValues, EnvValues, unknown>) => unknown;
  readonly dispose: ((value: unknown, ctx: DisposeContext) => unknown) | undefined;
}

export interface Compiled {
  readonly path: readonly string[];
  readonly description: string;
  readonly effect: Effect;
  /** The input field naming what a write or destructive command changes; `--confirm` repeats it on a destructive one. */
  readonly target: string | undefined;
  readonly shape: Shape;
  /** The input schema the command is called with. */
  readonly input: z.ZodObject;
  readonly fields: readonly InputField[];
  /** Set on a destructive command, whose call restates its Target in `--confirm`. */
  readonly confirm: Confirm | undefined;
  /** Fields only a flag sets, never `--input`, as `confirm` restates the Target on the command line. */
  readonly flagOnly: readonly string[];
  readonly positionals: readonly string[];
  /** Its own, and every used resource's, transitively. */
  readonly errors: ErrorCodes;
  /** Its own, and every used resource's, transitively. */
  readonly env: CompiledEnv;
  /** What the command's own `env` declares, and a write job's status command's, without their resources'. */
  readonly ownEnv: readonly z.ZodObject[];
  /** The resources on its Context. */
  readonly uses: readonly Used[];
  /** The resources a call reaches from: its own `uses`, and a write job's status command's. */
  readonly reaches: readonly Used[];
  /** Every resource it uses, transitively, once each, in the order they are created. */
  readonly resources: readonly CompiledResource[];
  readonly requires: RequirementFields;
  readonly examples?: readonly Example<z.ZodObject>[];
  /** What the data is checked against, when the command declares it. */
  readonly output: z.ZodType | undefined;
  /** The paths `--fields` can name in the result. */
  readonly selectable: Selectable;
  readonly render: ((data: unknown) => string) | undefined;
  readonly savesFiles: boolean;
  /** The global flags the command takes besides its input. */
  readonly globals: readonly GlobalName[];
  readonly refused: readonly Refusal[];
}

export function envOf(schemas: readonly z.ZodObject[]): CompiledEnv {
  const byName = new Map(
    schemas.flatMap(fieldsFrom).map((variable) => [variable.key, variable] as const),
  );
  return { schemas, variables: [...byName.values()] };
}

const jobShape = (): JobShape => ({
  [WAIT]: z
    .number()
    .int()
    .min(0)
    .max(MAX_WAIT_S)
    .default(DEFAULT_WAIT_S)
    .describe("Seconds to wait for the job to finish before handing back next; 0 checks once"),
});

/** A command compiled, or why its definition cannot be. */
type Compilation =
  | { readonly ok: true; readonly compiled: Compiled }
  | { readonly ok: false; readonly issues: readonly string[] };

function listIssues(definition: Command, limit: number): string[] {
  const added = [...Object.keys(listShape(limit)), EXPORT, OUTPUT_DIR].filter((key) =>
    Object.hasOwn(definition.input.shape, key),
  );
  return [
    ...((definition.effect ?? "read") === "read"
      ? []
      : ['A List Command must have effect "read".']),
    ...(definition.output?._zod.def.type === "array"
      ? []
      : ["A List Command's output must be a z.array()."]),
    ...added.map((key) => `Input field "${key}" is added by list; remove it from input.`),
    ...((definition.examples ?? []).some((example) =>
      strayOutputDir(example.input, definition.savesFiles === true),
    )
      ? [`An example gives outputDir without export: ${OUTPUT_DIR_HINT}.`]
      : []),
    ...(Number.isInteger(limit) && limit >= 1
      ? []
      : [`list.limit must be an integer of at least 1, got ${limit}.`]),
  ];
}

const EFFECTS: readonly unknown[] = ["read", "write", "destructive"];

/** Why `target` cannot name what the command changes, as a caller restates it. */
function targetIssues(definition: Command, effect: Effect): string[] {
  const target: unknown = definition.target;
  if (target === undefined) {
    return effect === "destructive"
      ? ["A destructive command must declare target, the input field naming what it changes."]
      : [];
  }
  if (effect === "read") return ["A read command has no target; it changes nothing."];
  const field = fieldsFrom(definition.input).find((each) => each.key === target);
  const named = `Target ${JSON.stringify(target)}`;
  if (!field) return [`${named} is not an input field.`];
  return [
    ...targetFieldIssues(field, named),
    ...(effect === "destructive" && Object.hasOwn(definition.input.shape, CONFIRM)
      ? [`Input field "${CONFIRM}" is added by destructive; remove it from input.`]
      : []),
  ];
}

/** Why a caller could not name `field` on every call, or repeat it in `--confirm`. */
function targetFieldIssues(field: FieldSpec, named: string): string[] {
  const unnamed =
    field.required && field.default === undefined
      ? []
      : [`${named} is optional or has a default; the caller must name it on every call.`];
  if (field.nullable) return [...unnamed, `${named} is nullable; a Target names something.`];
  return field.kind === "object" || field.kind === "record" || field.kind === "json"
    ? [...unnamed, `${named} is an object or JSON field, which --confirm cannot repeat.`]
    : unnamed;
}

/** What `job` declares, read without trusting its type, since a definition from JavaScript reaches `createCli` untyped. */
type JobDecl =
  | { readonly kind: "none" }
  | { readonly kind: "done"; readonly done: (status: unknown) => boolean }
  | { readonly kind: "resume"; readonly resume: unknown }
  | { readonly kind: "malformed" };

function jobOf(definition: Command): JobDecl {
  const job: unknown = definition.job;
  if (job === undefined) return { kind: "none" };
  if (!isRecord(job)) return { kind: "malformed" };
  const { done } = job;
  if (typeof done === "function" && !("resume" in job)) {
    return { kind: "done", done: (status) => Reflect.apply(done, undefined, [status]) === true };
  }
  if ("resume" in job && done === undefined) return { kind: "resume", resume: job.resume };
  return { kind: "malformed" };
}

const isChange = (
  definition: Command,
): definition is Extract<Command, { readonly effect: ChangeEffect }> =>
  definition.effect === "write" || definition.effect === "destructive";

// The types already demand these; a definition from JavaScript can still lack them.
function changeIssues(definition: Command, effect: Effect, job: JobDecl): string[] {
  if (!isChange(definition)) return [];
  const phases: unknown[] = [definition.plan, definition.apply];
  return [
    ...(job.kind === "resume" || definition.output
      ? []
      : [`A ${effect} command must declare output.`]),
    ...(phases.every((phase) => typeof phase === "function") && definition.run === undefined
      ? []
      : [`A ${effect} command defines plan and apply, not run.`]),
  ];
}

/** Why `job` does not fit the command, or names no read job of the tree in `resume`. */
function jobIssues(
  definition: Command,
  job: JobDecl,
  statusOf: (definition: unknown) => Compiled | undefined,
): string[] {
  if (job.kind === "none") return [];
  const added = Object.hasOwn(definition.input.shape, WAIT)
    ? [`Input field "${WAIT}" is added by job; remove it from input.`]
    : [];
  if (definition.list) return ["A List Command cannot be a job; drop job or list.", ...added];
  if (job.kind === "malformed") {
    return [
      "job must be { done } on a read command, or { resume } on a write or destructive command.",
      ...added,
    ];
  }
  if (job.kind === "done") {
    return [
      ...(isChange(definition)
        ? [
            "A write job declares job: { resume: statusCommand }, the read job that reports on it, not done.",
          ]
        : []),
      ...(!isChange(definition) && !definition.output
        ? ["A read job must declare output, the status run returns."]
        : []),
      ...added,
    ];
  }
  if (!isChange(definition)) {
    return [
      "job: { resume } is for a write or destructive command that starts the job; a read job declares job: { done }.",
      ...added,
    ];
  }
  return [
    ...(definition.output
      ? ["A write job declares no output; its output is its status command's."]
      : []),
    ...(statusOf(job.resume)?.shape.kind === "readJob"
      ? []
      : ["job.resume must be a read job in this CLI, a command with job: { done }."]),
    ...added,
  ];
}

const isEffect = (effect: unknown): effect is Effect => EFFECTS.includes(effect);

function effectIssues(definition: Command, job: JobDecl): string[] {
  const effect: unknown = definition.effect ?? "read";
  if (!isEffect(effect)) {
    return [`Effect ${JSON.stringify(effect)} is not one of read, write, destructive.`];
  }
  return [...changeIssues(definition, effect, job), ...targetIssues(definition, effect)];
}

/** A destructive command's input as it is called: its own fields plus `confirm`, parsed by the Target's own schema. */
function confirmed(input: z.ZodObject, target: string): z.ZodObject {
  const schema = fieldSchema(input, target);
  if (!schema) throw new Error(`Target "${target}" was compiled without its input field.`);
  return input.extend({
    [CONFIRM]: schema
      .optional()
      .describe("The Target repeated, to run the command; a dry run hands back the call with it"),
  });
}

function inputFields(
  own: z.ZodObject,
  called: z.ZodObject,
  added: ReadonlySet<string>,
  requiredByEffect: ReadonlySet<string>,
): InputField[] {
  const ownerOf = (key: string): InputField["owner"] => {
    if (Object.hasOwn(own.shape, key)) return "author";
    return added.has(key) ? "resource" : "framework";
  };
  return fieldsFrom(called).map((field) => ({
    ...field,
    shownRequired: field.required || requiredByEffect.has(field.key),
    owner: ownerOf(field.key),
  }));
}

function requiredOnEffect(resources: readonly JoinedResource[], effect: Effect): Set<string> {
  return new Set(
    resources.flatMap(({ resource }) =>
      Object.entries(resource.requiredOn ?? {}).flatMap(([key, effects]) =>
        effects?.includes(effect) ? [key] : [],
      ),
    ),
  );
}

function resourceInput(
  resources: readonly JoinedResource[],
  input: z.ZodObject,
): { readonly shape: z.ZodRawShape; readonly issues: readonly string[] } {
  const owners = new Map<string, string[]>();
  const shape: Record<string, z.ZodType> = {};
  for (const { input: added, name } of resources) {
    for (const [key, schema] of Object.entries<z.ZodType>(added?.shape ?? {})) {
      owners.set(key, [...(owners.get(key) ?? []), `resource "${name}"`]);
      shape[key] = schema;
    }
  }
  const issues = [...owners].flatMap(([key, by]) => {
    if (by.length > 1) {
      return [`Input field "${key}" is added by both ${by.join(" and ")}; rename one.`];
    }
    return Object.hasOwn(input.shape, key)
      ? [`Input field "${key}" is added by ${by.join("")}; remove it from input.`]
      : [];
  });
  return { shape, issues };
}

function confirmOf(definition: Command, fields: readonly InputField[]): Confirm | undefined {
  const target = fields.find((field) => field.key === definition.target);
  return definition.effect === "destructive" && target ? { target } : undefined;
}

/** A destructive command's input gains `confirm`. */
function withConfirm(definition: Command, input: z.ZodObject): z.ZodObject {
  return definition.effect === "destructive" && definition.target !== undefined
    ? confirmed(input, definition.target)
    : input;
}

/** How the command runs, and the input it is called with. */
function shapeOf(
  definition: Command,
  job: JobDecl,
  status: Compiled | undefined,
): { readonly shape: Shape; readonly input: z.ZodObject } {
  if (definition.list) {
    const { limit } = definition.list;
    return {
      shape: { kind: "list", limit, run: definition.run },
      input: definition.input.extend(listShape(limit)).extend(exportShape),
    };
  }
  if (definition.effect === "write" || definition.effect === "destructive") {
    if (definition.job) {
      if (!status) throw new Error("A write job was compiled without its status command.");
      return {
        shape: { kind: "writeJob", plan: definition.plan, apply: definition.apply, resume: status },
        input: withConfirm(definition, definition.input.extend(jobShape())),
      };
    }
    return {
      shape: {
        kind: "write",
        plan: definition.plan,
        apply: definition.apply,
        applied: definition.applied,
      },
      input: withConfirm(definition, definition.input),
    };
  }
  if (job.kind === "done") {
    return {
      shape: { kind: "readJob", done: job.done, run: definition.run },
      input: definition.input.extend(jobShape()),
    };
  }
  return { shape: { kind: "read", run: definition.run }, input: definition.input };
}

const isReserved = (key: string): boolean => RESERVED_KEYS.some((reserved) => reserved === key);

/** Each `uses` entry, or why it cannot be one. */
function usedOf(uses: Uses | undefined, at: string): { used: Used[]; issues: string[] } {
  const entries = Object.entries(uses ?? {});
  // A resource imported from a module still loading, in a circular import, is undefined at runtime.
  const missing = entries.filter(
    ([, resource]: readonly [string, unknown]) => resource === undefined,
  );
  return {
    used: entries.filter(([, resource]: readonly [string, unknown]) => resource !== undefined),
    issues: [
      ...entries
        .filter(([key]) => isReserved(key))
        .map(([key]) => `${at}uses key "${key}" is a field the Context already has; rename it.`),
      ...missing.map(
        ([key]) =>
          `${at}uses key "${key}" is undefined, as a circular import leaves it; define the resource in a module that does not import this one.`,
      ),
    ],
  };
}

type JoinedResource = Omit<CompiledResource, "requires">;

interface Joined {
  readonly resources: readonly JoinedResource[];
  readonly issues: readonly string[];
}

function requiredOnIssues(resource: Resource, at: string): string[] {
  const required = new Set(
    fieldsFrom(resource.input ?? z.object({})).flatMap((field) =>
      field.required ? [field.key] : [],
    ),
  );
  return Object.keys(resource.requiredOn ?? {})
    .filter((key) => required.has(key))
    .map(
      (key) =>
        `${at}requiredOn field "${key}" is not optional, so the input check fails before create can; make it .optional().`,
    );
}

/** Every resource `used` needs, transitively, each after the ones it uses and once each. */
function joinResources(used: readonly Used[]): Joined {
  const resources: JoinedResource[] = [];
  const issues: string[] = [];
  const visit = (each: readonly Used[], prefix: string): void => {
    for (const [key, resource] of each) {
      if (resources.some((compiled) => compiled.resource === resource)) continue;
      const name = `${prefix}${key}`;
      const own = usedOf(resource.uses, `resource "${name}": `);
      issues.push(...own.issues, ...requiredOnIssues(resource, `resource "${name}": `));
      visit(own.used, `${name}.`);
      resources.push({
        resource,
        name,
        env: resource.env,
        input: resource.input,
        uses: own.used,
        create: (ctx) => resource.create(ctx),
        dispose: resource.dispose && ((value, ctx) => resource.dispose?.(value, ctx)),
      });
    }
  };
  visit(used, "");
  return { resources, issues };
}

type Declared = readonly [code: string, def: ErrorCodeDef, by: string];

const declaredBy = (errors: ErrorCodes | undefined, by: string): Declared[] =>
  Object.entries(errors ?? {}).map(([code, def]) => [code, def, by] as const);

/** Each code once, or the codes declared with two Exit Classes. */
function joinErrors(declared: readonly Declared[]): { errors: ErrorCodes; issues: string[] } {
  const first = new Map<string, readonly [ErrorCodeDef, string]>();
  const issues: string[] = [];
  for (const [code, def, by] of declared) {
    const earlier = first.get(code);
    if (!earlier) first.set(code, [def, by]);
    else if (earlier[0].exit !== def.exit) {
      issues.push(
        `Error Code "${code}" is ${earlier[0].exit} in ${earlier[1]} and ${def.exit} in ${by}; give one code one Exit Class.`,
      );
    }
  }
  return {
    errors: Object.fromEntries([...first].map(([code, [def]]) => [code, def])),
    issues,
  };
}

/** Every input key is a declared field with a flag, so an input that keeps unknown keys cannot be called as typed. */
function inputIssues(input: z.ZodObject): string[] {
  const { catchall } = input.def;
  return catchall === undefined || catchall._zod.def.type === "never"
    ? []
    : [
        "Input accepts keys it does not declare, which have no flag; use z.object() or z.strictObject().",
      ];
}

function savesFilesIssues(definition: Command): string[] {
  const savesFiles: unknown = definition.savesFiles;
  if (savesFiles === undefined || savesFiles === false) return [];
  if (savesFiles !== true)
    return [`savesFiles must be true or false, got ${JSON.stringify(savesFiles)}.`];
  return Object.hasOwn(definition.input.shape, OUTPUT_DIR)
    ? [`Input field "${OUTPUT_DIR}" is added by savesFiles; remove it from input.`]
    : [];
}

const savesFilesOf = (definition: Command, status: Compiled | undefined): boolean =>
  definition.savesFiles === true || status?.savesFiles === true;

const ownEnvOf = (
  definition: Command,
  status: Compiled | undefined,
  writesFiles: boolean,
): z.ZodObject[] => [
  ...(definition.env ? [definition.env] : []),
  ...(status?.ownEnv ?? []),
  ...(writesFiles ? [OutputDirEnv] : []),
];

function definitionIssues(
  definition: Command,
  job: JobDecl,
  statusOf: (definition: unknown) => Compiled | undefined,
): string[] {
  return [
    ...inputIssues(definition.input),
    ...savesFilesIssues(definition),
    ...outputFileIdIssues({
      input: definition.input,
      output: definition.output,
      env: definition.env,
    }),
    ...(definition.list
      ? [...listIssues(definition, definition.list.limit), ...targetIssues(definition, "read")]
      : effectIssues(definition, job)),
    ...jobIssues(definition, job, statusOf),
    ...appliedIssues(definition, job),
  ];
}

const appliedIssues = (definition: Command, job: JobDecl): string[] =>
  definition.applied === undefined || (isChange(definition) && job.kind === "none")
    ? []
    : ["applied is for a write or destructive command that is not a job."];

/**
 * Compiles one definition. `statusOf` finds a write job's status command among those already compiled.
 * A write job joins its status command's env, Error Codes and resources, so one scope serves both.
 */
function compile(
  definition: Command,
  path: readonly string[],
  statusOf: (definition: unknown) => Compiled | undefined = () => undefined,
): Compilation {
  const job = jobOf(definition);
  const status = job.kind === "resume" ? statusOf(job.resume) : undefined;
  const direct = usedOf(definition.uses, "");
  const reaches = [...direct.used, ...(status?.uses ?? [])];
  const joined = joinResources(reaches);
  const { errors, issues: errorIssues } = joinErrors([
    ...declaredBy(definition.errors, "the command"),
    ...(status ? declaredBy(status.errors, `status command "${status.path.join(" ")}"`) : []),
    ...joined.resources.flatMap(({ resource, name }) =>
      declaredBy(resource.errors, `resource "${name}"`),
    ),
  ]);
  const stated = statedRequirements(definition.requires, joined.resources);
  const issues = [
    ...definitionIssues(definition, job, statusOf),
    ...direct.issues,
    ...joined.issues,
    ...errorIssues,
    ...stated.issues,
  ];
  if (issues.length) return { ok: false, issues };
  const { shape, input: shapedInput } = shapeOf(definition, job, status);
  const savesFiles = savesFilesOf(definition, status);
  const writesFiles = savesFiles || shape.kind === "list";
  const ownInput = writesFiles ? shapedInput.extend(outputDirShape) : shapedInput;
  const added = resourceInput(joined.resources, ownInput);
  if (added.issues.length) return { ok: false, issues: added.issues };
  const input = ownInput.extend(added.shape);
  const ownEnv = ownEnvOf(definition, status, writesFiles);
  const resourceEnv = joined.resources.flatMap(({ env }) => (env ? [env] : []));
  const output = status ? status.output : definition.output;
  const changes = shape.kind === "write" || shape.kind === "writeJob";
  const effect = definition.effect ?? "read";
  const fields = inputFields(
    definition.input,
    input,
    new Set(Object.keys(added.shape)),
    requiredOnEffect(joined.resources, effect),
  );
  return {
    ok: true,
    compiled: {
      path,
      description: definition.description,
      effect,
      target: definition.target,
      shape,
      input,
      fields,
      confirm: confirmOf(definition, fields),
      flagOnly: definition.effect === "destructive" ? [CONFIRM] : [],
      positionals: definition.positionals ?? [],
      errors,
      env: envOf([...ownEnv, ...resourceEnv]),
      ownEnv,
      uses: direct.used,
      reaches,
      resources: joined.resources.map((resource) => ({
        ...resource,
        requires: stated.byResource.get(resource.resource),
      })),
      requires: stated.fields,
      examples: definition.examples,
      output,
      selectable: output ? selectableOf(toJsonSchema(output, "output")) : ANY_FIELD,
      render: status ? status.render : definition.render,
      savesFiles,
      globals: [
        "help",
        "schema",
        "json",
        "input",
        "fields",
        ...(changes ? (["dryRun"] as const) : []),
      ],
      refused: changes ? [] : [NO_DRY_RUN],
    },
  };
}

export interface CompiledTree {
  /** Every command that compiles, depth-first in definition order. */
  readonly commands: readonly Compiled[];
  /** Why a command did not compile, each as `<path>: <issue>`. */
  readonly issues: readonly string[];
  /** The Compiled command of a definition, at its first path when the tree holds it twice. */
  of(definition: Command): Compiled | undefined;
}

function entriesOf(
  tree: CommandTree,
  prefix: readonly string[],
): (readonly [Command, readonly string[]])[] {
  return Object.entries(tree).flatMap(([name, node]) => {
    const path = [...prefix, name];
    return isCommand(node) ? [[node, path] as const] : entriesOf(node, path);
  });
}

const startsJob = (definition: Command): boolean => jobOf(definition).kind === "resume";

/** Every command that compiles, and the issues of those that do not, each as `<path>: <issue>`. */
export function compileTree(tree: CommandTree): CompiledTree {
  const entries = entriesOf(tree, []);
  const byDefinition = new Map<unknown, Compiled>();
  const compileEach = (starts: boolean) =>
    entries.map(([definition, path]) => {
      if (startsJob(definition) !== starts) return undefined;
      const compilation = compile(definition, path, (named) => byDefinition.get(named));
      if (compilation.ok && !byDefinition.has(definition)) {
        byDefinition.set(definition, compilation.compiled);
      }
      return compilation;
    });
  // A write job joins its status command, so every other command is compiled first.
  const others = compileEach(false);
  const starters = compileEach(true);
  const compiled = entries.flatMap(([, path], i) => {
    const compilation = others[i] ?? starters[i];
    return compilation ? [[path, compilation] as const] : [];
  });
  return {
    commands: compiled.flatMap(([, compilation]) => (compilation.ok ? [compilation.compiled] : [])),
    issues: compiled.flatMap(([path, compilation]) =>
      compilation.ok ? [] : compilation.issues.map((issue) => `${path.join(" ")}: ${issue}`),
    ),
    of: (definition) => byDefinition.get(definition),
  };
}
