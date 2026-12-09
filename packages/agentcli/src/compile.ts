import { z } from "zod";

import {
  type Adds,
  type CalledInput,
  calledInput,
  type Confirm,
  type Declaration,
  type InputField,
  inputIssues,
  type JobInput,
  type JobParts,
  type ListParts,
  type Parts,
} from "./called-input.ts";
import type {
  AgainContext,
  AppliedContext,
  ChangeEffect,
  Command,
  CommandTree,
  Context,
  Example,
  ListContext,
  ListInput,
  Resume,
  ResumeContext,
} from "./command.ts";
import { isCommand } from "./command.ts";
import { type CompiledEnv, type EnvValues, envOf } from "./env.ts";
import type { ErrorCodeDef, ErrorCodes } from "./errors.ts";
import { ANY_FIELD, type Selectable, selectableOf } from "./fields.ts";
import type { GlobalName, Refusal } from "./global-flags.ts";
import { isRecord } from "./internal/guards.ts";
import type { RequirementFields } from "./internal/requirement-fields.ts";
import { outputFileIdIssues } from "./output-file.ts";
import { folderEnv } from "./output-folder.ts";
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

const NO_DRY_RUN: Refusal = {
  kind: "global",
  flag: "dryRun",
  code: "DRY_RUN_UNSUPPORTED",
  reason: "only reads, so it has no dry run",
  hint: "Run it without --dry-run; it changes nothing.",
};

interface ReadShape {
  readonly kind: "read";
  readonly called: CalledInput<Parts>;
  readonly run: (input: z.output<z.ZodObject>, ctx: Context<ErrorCodes, EnvValues>) => unknown;
}

interface ListRunShape {
  readonly kind: "list";
  readonly called: CalledInput<ListParts>;
  /** The default of `--limit`. */
  readonly limit: number;
  readonly run: (
    input: z.output<z.ZodObject> & ListInput,
    ctx: ListContext<ErrorCodes, EnvValues>,
  ) => unknown;
}

interface WriteShape {
  readonly kind: "write";
  readonly called: CalledInput<Parts>;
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
  readonly called: JobInput;
  readonly done: (status: unknown) => boolean;
  readonly run: ReadShape["run"];
}

interface WriteJobShape {
  readonly kind: "writeJob";
  readonly called: CalledInput<JobParts>;
  readonly plan: WriteShape["plan"];
  readonly apply: (
    changes: unknown,
    ctx: Context<ErrorCodes, EnvValues> & ResumeContext<z.ZodObject>,
  ) => Resume | Promise<Resume>;
  /** The read job that reports on the job `apply` starts. */
  readonly resume: StatusCommand;
}

type StatusCommand = Compiled & { readonly shape: ReadJobShape };

const isStatus = (command: Compiled | undefined): command is StatusCommand =>
  command?.shape.kind === "readJob";

/** How a call runs the command: one runner per kind. */
export type Shape = ReadShape | ListRunShape | ReadJobShape | WriteShape | WriteJobShape;

export type { Effect } from "./resource.ts";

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
  readonly summary: string;
  readonly description: string | undefined;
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
  readonly listedEnv: CompiledEnv;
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

/** A command compiled, or why its definition cannot be. */
type Compilation =
  | { readonly ok: true; readonly compiled: Compiled }
  | { readonly ok: false; readonly issues: readonly string[] };

function listIssues(definition: Command, limit: number): string[] {
  return [
    ...((definition.effect ?? "read") === "read"
      ? []
      : ['A List Command must have effect "read".']),
    ...(definition.output?._zod.def.type === "array"
      ? []
      : ["A List Command's output must be a z.array()."]),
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
  return field ? targetFieldIssues(field, named) : [`${named} is not an input field.`];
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
  if (definition.list) return ["A List Command cannot be a job; drop job or list."];
  if (job.kind === "malformed") {
    return [
      "job must be { done } on a read command, or { resume } on a write or destructive command.",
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
    ];
  }
  if (!isChange(definition)) {
    return [
      "job: { resume } is for a write or destructive command that starts the job; a read job declares job: { done }.",
    ];
  }
  return [
    ...(definition.output
      ? ["A write job declares no output; its output is its status command's."]
      : []),
    ...(isStatus(statusOf(job.resume))
      ? []
      : ["job.resume must be a read job in this CLI, a command with job: { done }."]),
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

function requiredOnEffect(resources: readonly JoinedResource[], effect: Effect): Set<string> {
  return new Set(
    resources.flatMap(({ resource }) =>
      Object.entries(resource.requiredOn ?? {}).flatMap(([key, effects]) =>
        effects?.includes(effect) ? [key] : [],
      ),
    ),
  );
}

/** How the command runs, and the input it is called with. */
function shapeOf(
  definition: Command,
  job: JobDecl,
  status: StatusCommand | undefined,
  declared: Declaration,
): Shape {
  if (definition.list) {
    const { limit } = definition.list;
    return {
      kind: "list",
      limit,
      run: definition.run,
      called: calledInput({ ...declared, adds: { kind: "list", limit } }),
    };
  }
  if (definition.effect === "write" || definition.effect === "destructive") {
    if (definition.job) {
      if (!status) throw new Error("A write job was compiled without its status command.");
      return {
        kind: "writeJob",
        plan: definition.plan,
        apply: definition.apply,
        resume: status,
        called: calledInput({ ...declared, adds: { kind: "job" } }),
      };
    }
    return {
      kind: "write",
      plan: definition.plan,
      apply: definition.apply,
      applied: definition.applied,
      called: calledInput({ ...declared, adds: { kind: "none" } }),
    };
  }
  if (job.kind === "done") {
    return {
      kind: "readJob",
      done: job.done,
      run: definition.run,
      called: calledInput({ ...declared, adds: { kind: "job" } }),
    };
  }
  return {
    kind: "read",
    run: definition.run,
    called: calledInput({ ...declared, adds: { kind: "none" } }),
  };
}

const addsOf = (definition: Command, job: JobDecl): Adds => {
  if (definition.list) return { kind: "list", limit: definition.list.limit };
  return job.kind === "none" ? { kind: "none" } : { kind: "job" };
};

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
function catchallIssues(input: z.ZodObject): string[] {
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
  return savesFiles === true
    ? []
    : [`savesFiles must be true or false, got ${JSON.stringify(savesFiles)}.`];
}

const savesFilesOf = (definition: Command, status: StatusCommand | undefined): boolean =>
  definition.savesFiles === true || status?.savesFiles === true;

const ownEnvOf = (definition: Command, status: StatusCommand | undefined): z.ZodObject[] => [
  ...(definition.env ? [definition.env] : []),
  ...(status?.ownEnv ?? []),
];

function definitionIssues(
  definition: Command,
  job: JobDecl,
  statusOf: (definition: unknown) => Compiled | undefined,
): string[] {
  return [
    ...catchallIssues(definition.input),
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
  const named = job.kind === "resume" ? statusOf(job.resume) : undefined;
  const status = isStatus(named) ? named : undefined;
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
  const effect = definition.effect ?? "read";
  const savesFiles = savesFilesOf(definition, status);
  const declared: Declaration = {
    own: definition.input,
    adds: addsOf(definition, job),
    confirms: definition.effect === "destructive" ? definition.target : undefined,
    savesFiles,
    resources: joined.resources,
    shownRequired: requiredOnEffect(joined.resources, effect),
    examples: (definition.examples ?? []).map((example) => example.input),
  };
  const issues = [
    ...definitionIssues(definition, job, statusOf),
    ...inputIssues(declared),
    ...direct.issues,
    ...joined.issues,
    ...errorIssues,
    ...stated.issues,
  ];
  if (issues.length) return { ok: false, issues };
  const shape = shapeOf(definition, job, status, declared);
  const { called } = shape;
  const writesFiles = savesFiles || shape.kind === "list";
  const ownEnv = ownEnvOf(definition, status);
  const resourceEnv = joined.resources.flatMap(({ env }) => (env ? [env] : []));
  const output = status ? status.output : definition.output;
  const changes = shape.kind === "write" || shape.kind === "writeJob";
  return {
    ok: true,
    compiled: {
      path,
      summary: definition.summary,
      description: definition.description,
      effect,
      target: definition.target,
      shape,
      input: called.schema,
      fields: called.fields,
      confirm: called.confirm,
      flagOnly: called.flagOnly,
      positionals: definition.positionals ?? [],
      errors,
      env: envOf([...ownEnv, ...resourceEnv]),
      listedEnv: envOf([...ownEnv, ...folderEnv(writesFiles), ...resourceEnv]),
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
      refused: [...(changes ? [] : [NO_DRY_RUN]), ...called.refused],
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

export function entriesOf(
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
