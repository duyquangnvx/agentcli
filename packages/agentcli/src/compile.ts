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
import type { ErrorCodes, FrameworkCode } from "./errors.ts";
import { ANY_FIELD, type Selectable, selectableOf } from "./fields.ts";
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
export interface Compiled {
  readonly path: readonly string[];
  readonly description: string;
  readonly effect: "read" | "write";
  readonly shape: Shape;
  /** The input schema the command is called with. */
  readonly input: z.ZodObject;
  readonly fields: readonly InputField[];
  readonly positionals: readonly string[];
  readonly errors: ErrorCodes;
  readonly env: CompiledEnv;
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

function envOf(schemas: readonly z.ZodObject[]): CompiledEnv {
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

const EFFECTS: readonly unknown[] = ["read", "write"];

// The types already demand these; a definition from JavaScript can still lack them.
function writeIssues(definition: Command): string[] {
  if (definition.effect !== "write") return [];
  const phases: unknown[] = [definition.plan, definition.apply];
  return [
    ...(definition.output ? [] : ["A write command must declare output."]),
    ...(phases.every((phase) => typeof phase === "function") && definition.run === undefined
      ? []
      : ["A write command defines plan and apply, not run."]),
  ];
}

function effectIssues(definition: Command): string[] {
  const effect: unknown = definition.effect ?? "read";
  if (!EFFECTS.includes(effect))
    return [`Effect ${JSON.stringify(effect)} is not one of read, write.`];
  return writeIssues(definition);
}

function inputFields(own: z.ZodObject, called: z.ZodObject): InputField[] {
  return fieldsFrom(called).map((field) => ({
    ...field,
    owner: Object.hasOwn(own.shape, field.key) ? "author" : "framework",
  }));
}

export function compile(definition: Command, path: readonly string[]): Compilation {
  let shape: Shape;
  let input: z.ZodObject;
  const issues = definition.list
    ? listIssues(definition, definition.list.limit)
    : effectIssues(definition);
  if (issues.length) return { ok: false, issues };
  if (definition.list) {
    const { limit } = definition.list;
    shape = { kind: "list", limit, run: definition.run };
    input = definition.input.extend(listShape(limit));
  } else if (definition.effect === "write") {
    shape = { kind: "write", plan: definition.plan, apply: definition.apply };
    input = definition.input;
  } else {
    shape = { kind: "read", run: definition.run };
    input = definition.input;
  }
  return {
    ok: true,
    compiled: {
      path,
      description: definition.description,
      effect: shape.kind === "write" ? "write" : "read",
      shape,
      input,
      fields: inputFields(definition.input, input),
      positionals: definition.positionals ?? [],
      errors: definition.errors ?? {},
      env: envOf(definition.env ? [definition.env] : []),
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
