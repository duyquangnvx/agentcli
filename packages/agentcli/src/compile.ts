import { z } from "zod";
import type {
  Command,
  CommandTree,
  Context,
  Example,
  ListContext,
  ListInput,
  ListShape,
} from "./command.ts";
import { isCommand } from "./command.ts";
import type { ErrorCodeDef, ErrorCodes, FrameworkCode } from "./errors.ts";
import { ANY_FIELD, type Selectable, selectableOf } from "./fields.ts";
import {
  type DisposeContext,
  RESERVED_KEYS,
  type Resource,
  type ResourceContext,
  type Uses,
} from "./resource.ts";
import { type FieldSpec, fieldsFrom, toJsonSchema } from "./schema.ts";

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
  version: { takesValue: false, description: "Print the version" },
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
  readonly apply: (changes: unknown, ctx: Context<ErrorCodes, EnvValues>) => unknown;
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
export type Shape = ReadShape | ListRunShape | WriteShape;

/** An input field, and whether the framework adds it, as `list` adds `limit` and `cursor`. */
export interface InputField extends FieldSpec {
  readonly owner: "author" | "framework";
}

/** A command with everything the framework adds to it, read by every other module. */
export type Effect = "read" | "write" | "destructive";

/** The field the framework adds to a destructive command's input, repeating its Target. */
export const CONFIRM = "confirm";

/** A resource's field on a Context, and the resource that fills it. */
export type Used = readonly [key: string, resource: Resource];

/** A resource with what the framework needs to create and dispose it. */
export interface CompiledResource {
  /** Who it is: replacements and shared instances are keyed by it. */
  readonly resource: Resource;
  /** The `uses` key that first reached it, naming it in logs. */
  readonly name: string;
  readonly env: z.ZodObject | undefined;
  readonly uses: readonly Used[];
  readonly create: (ctx: ResourceContext<ErrorCodes, EnvValues>) => unknown;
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
  /** Fields only a flag sets, never `--input`, as `confirm` restates the Target on the command line. */
  readonly flagOnly: readonly string[];
  readonly positionals: readonly string[];
  /** Its own, and every used resource's, transitively. */
  readonly errors: ErrorCodes;
  /** Its own, and every used resource's, transitively. */
  readonly env: CompiledEnv;
  /** What the command's own `env` declares, without its resources'. */
  readonly ownEnv: z.ZodObject | undefined;
  /** The resources on its Context. */
  readonly uses: readonly Used[];
  /** Every resource it uses, transitively, once each, in the order they are created. */
  readonly resources: readonly CompiledResource[];
  readonly examples: readonly Example<z.ZodObject>[];
  /** What the data is checked against, when the command declares it. */
  readonly output: z.ZodType | undefined;
  /** The paths `--fields` can name in the result. */
  readonly selectable: Selectable;
  readonly render: ((data: unknown) => string) | undefined;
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

const listShape = (limit: number): ListShape => ({
  limit: z.number().int().min(1).default(limit).describe("The maximum number of items to return"),
  cursor: z
    .string()
    .optional()
    .describe("Where to continue, taken from a previous call's next.cursor"),
});

/** A command compiled, or why its definition cannot be. */
export type Compilation =
  | { readonly ok: true; readonly compiled: Compiled }
  | { readonly ok: false; readonly issues: readonly string[] };

function listIssues(definition: Command, limit: number): string[] {
  const added = Object.keys(listShape(limit)).filter((key) =>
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
  return field.kind === "object" || field.kind === "json"
    ? [...unnamed, `${named} is an object or JSON field, which --confirm cannot repeat.`]
    : unnamed;
}

// The types already demand these; a definition from JavaScript can still lack them.
function changeIssues(definition: Command, effect: Effect): string[] {
  if (definition.effect !== "write" && definition.effect !== "destructive") return [];
  const phases: unknown[] = [definition.plan, definition.apply];
  return [
    ...(definition.output ? [] : [`A ${effect} command must declare output.`]),
    ...(phases.every((phase) => typeof phase === "function") && definition.run === undefined
      ? []
      : [`A ${effect} command defines plan and apply, not run.`]),
  ];
}

const isEffect = (effect: unknown): effect is Effect => EFFECTS.includes(effect);

function effectIssues(definition: Command): string[] {
  const effect: unknown = definition.effect ?? "read";
  if (!isEffect(effect)) {
    return [`Effect ${JSON.stringify(effect)} is not one of read, write, destructive.`];
  }
  return [...changeIssues(definition, effect), ...targetIssues(definition, effect)];
}

/** A destructive command's input as it is called: its own fields plus `confirm`, parsed by the Target's own schema. */
function confirmed(input: z.ZodObject, target: string): z.ZodObject {
  const schema = input.shape[target];
  if (!schema) throw new Error(`Target "${target}" was compiled without its input field.`);
  return input.extend({
    [CONFIRM]: schema
      .optional()
      .describe("The Target repeated, to run the command; a dry run hands back the call with it"),
  });
}

function inputFields(own: z.ZodObject, called: z.ZodObject): InputField[] {
  return fieldsFrom(called).map((field) => ({
    ...field,
    owner: Object.hasOwn(own.shape, field.key) ? "author" : "framework",
  }));
}

/** How the command runs, and the input it is called with. */
function shapeOf(definition: Command): { readonly shape: Shape; readonly input: z.ZodObject } {
  if (definition.list) {
    const { limit } = definition.list;
    return {
      shape: { kind: "list", limit, run: definition.run },
      input: definition.input.extend(listShape(limit)),
    };
  }
  if (definition.effect === "write" || definition.effect === "destructive") {
    return {
      shape: { kind: "write", plan: definition.plan, apply: definition.apply },
      input:
        definition.effect === "destructive" && definition.target !== undefined
          ? confirmed(definition.input, definition.target)
          : definition.input,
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

interface Joined {
  readonly resources: readonly CompiledResource[];
  readonly issues: readonly string[];
}

/** Every resource `used` needs, transitively, each after the ones it uses and once each. */
function joinResources(used: readonly Used[]): Joined {
  const resources: CompiledResource[] = [];
  const issues: string[] = [];
  const visit = (each: readonly Used[], prefix: string): void => {
    for (const [key, resource] of each) {
      if (resources.some((compiled) => compiled.resource === resource)) continue;
      const name = `${prefix}${key}`;
      const own = usedOf(resource.uses, `resource "${name}": `);
      issues.push(...own.issues);
      visit(own.used, `${name}.`);
      resources.push({
        resource,
        name,
        env: resource.env,
        uses: own.used,
        create: (ctx) => resource.create(ctx),
        dispose: resource.dispose && ((value, ctx) => resource.dispose?.(value, ctx)),
      });
    }
  };
  visit(used, "");
  return { resources, issues };
}

/** The command's codes and each resource's, or the codes declared with two Exit Classes. */
function joinErrors(
  own: ErrorCodes,
  resources: readonly CompiledResource[],
): { errors: ErrorCodes; issues: string[] } {
  const declared: (readonly [string, ErrorCodeDef, string])[] = [
    ...Object.entries(own).map(([code, def]) => [code, def, "the command"] as const),
    ...resources.flatMap(({ resource, name }) =>
      Object.entries(resource.errors ?? {}).map(
        ([code, def]) => [code, def, `resource "${name}"`] as const,
      ),
    ),
  ];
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

export function compile(definition: Command, path: readonly string[]): Compilation {
  const direct = usedOf(definition.uses, "");
  const joined = joinResources(direct.used);
  const { errors, issues: errorIssues } = joinErrors(definition.errors ?? {}, joined.resources);
  const issues = [
    ...(definition.list
      ? [...listIssues(definition, definition.list.limit), ...targetIssues(definition, "read")]
      : effectIssues(definition)),
    ...direct.issues,
    ...joined.issues,
    ...errorIssues,
  ];
  if (issues.length) return { ok: false, issues };
  const { shape, input } = shapeOf(definition);
  const resourceEnv = joined.resources.flatMap(({ env }) => (env ? [env] : []));
  return {
    ok: true,
    compiled: {
      path,
      description: definition.description,
      effect: definition.effect ?? "read",
      target: definition.target,
      shape,
      input,
      fields: inputFields(definition.input, input),
      flagOnly: definition.effect === "destructive" ? [CONFIRM] : [],
      positionals: definition.positionals ?? [],
      errors,
      env: envOf([...(definition.env ? [definition.env] : []), ...resourceEnv]),
      ownEnv: definition.env,
      uses: direct.used,
      resources: joined.resources,
      examples: definition.examples,
      output: definition.output,
      selectable: definition.output
        ? selectableOf(toJsonSchema(definition.output, "output"))
        : ANY_FIELD,
      render: definition.render,
      globals: [
        "help",
        "schema",
        "json",
        "input",
        "fields",
        ...(shape.kind === "write" ? (["dryRun"] as const) : []),
      ],
      refused: shape.kind === "write" ? [] : [NO_DRY_RUN],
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

function compileEntries(
  tree: CommandTree,
  prefix: readonly string[],
): (readonly [Command, readonly string[], Compilation])[] {
  return Object.entries(tree).flatMap(([name, node]) => {
    const path = [...prefix, name];
    return isCommand(node)
      ? [[node, path, compile(node, path)] as const]
      : compileEntries(node, path);
  });
}

/** Every command that compiles, and the issues of those that do not, each as `<path>: <issue>`. */
export function compileTree(tree: CommandTree): CompiledTree {
  const entries = compileEntries(tree, []);
  const issues = entries.flatMap(([, path, compilation]) =>
    compilation.ok ? [] : compilation.issues.map((issue) => `${path.join(" ")}: ${issue}`),
  );
  const compiled = entries.flatMap(([definition, , compilation]) =>
    compilation.ok ? [[definition, compilation.compiled] as const] : [],
  );
  const byDefinition = new Map<Command, Compiled>();
  for (const [definition, command] of compiled) {
    if (!byDefinition.has(definition)) byDefinition.set(definition, command);
  }
  return {
    commands: compiled.map(([, command]) => command),
    issues,
    of: (definition) => byDefinition.get(definition),
  };
}
