import { z } from "zod";
import { effectOf, isCommand, type AnyCommand, type CommandTree } from "./command.js";
import { UsageError } from "./errors.js";
import { camel, kebab, shellQuote, suggest } from "./util.js";

export type Kind = "string" | "number" | "boolean" | "array" | "object" | "json";

export interface FieldSpec {
  key: string;
  flag: string;
  kind: Kind;
  itemKind: Kind;
  required: boolean;
  description?: string;
  default?: unknown;
  enum?: unknown[];
}

export type JsonSchema = Record<string, any>;

/** Flags the framework owns. Input schemas may not use these keys. */
export const GLOBAL_FLAGS = {
  help: { takesValue: false, description: "Show help for the CLI or a command" },
  schema: { takesValue: false, description: "Print commands with input/output JSON Schema" },
  json: { takesValue: false, description: "Force the JSON envelope (default when stdout is not a TTY)" },
  input: { takesValue: true, description: "Whole input as JSON: inline, @file, or - for stdin. Flags override it" },
  fields: { takesValue: true, description: "Comma-separated dot-paths to keep in the result, checked against the output schema (not checked in a dry run)" },
  yes: { takesValue: false, description: "Confirm a destructive command" },
  dryRun: { takesValue: false, description: "Show what a write or destructive command would change, without changing it" },
  version: { takesValue: false, description: "Print the version" },
} as const;

export type GlobalName = keyof typeof GLOBAL_FLAGS;

export interface Globals {
  help: boolean;
  schema: boolean;
  yes: boolean;
  dryRun: boolean;
  version: boolean;
  input?: string;
  fields?: string[];
}

export function toJsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as JsonSchema;
  return rest;
}

function kindOf(schema: JsonSchema | undefined): Kind {
  if (!schema) return "json";
  const variants = (schema.anyOf as JsonSchema[] | undefined)?.filter((v) => v.type !== "null");
  if (variants?.length === 1) return kindOf(variants[0]);
  switch (schema.type) {
    case "string":
    case "boolean":
    case "array":
    case "object":
      return schema.type;
    case "number":
    case "integer":
      return "number";
    default:
      return schema.enum?.every((v: unknown) => typeof v === "string") ? "string" : "json";
  }
}

function unwrapNullable(schema: JsonSchema): JsonSchema {
  const variants = (schema.anyOf as JsonSchema[] | undefined)?.filter((v) => v.type !== "null");
  return variants?.length === 1 ? { ...schema, ...variants[0] } : schema;
}

function fieldsFrom(command: AnyCommand): FieldSpec[] {
  const schema = toJsonSchema(command.input, "input");
  const required = new Set<string>(schema.required ?? []);
  return Object.entries<JsonSchema>(schema.properties ?? {}).map(([key, raw]) => {
    const prop = unwrapNullable(raw);
    return {
      key,
      flag: `--${kebab(key)}`,
      kind: kindOf(prop),
      itemKind: kindOf(prop.items),
      required: required.has(key),
      description: raw.description,
      default: raw.default,
      enum: prop.enum ?? prop.items?.enum,
    };
  });
}

export interface CommandPath {
  readonly path: readonly string[];
  /** The CLI name followed by `path`. */
  readonly prefix: readonly string[];
  /** `prefix` as typed, e.g. `todo list`. */
  readonly label: string;
}

export function commandPath(cliName: string, path: readonly string[]): CommandPath {
  const prefix = [cliName, ...path];
  return { path, prefix, label: prefix.join(" ") };
}

export interface Resolved {
  path: string[];
  node: AnyCommand | CommandTree;
  rest: string[];
}

interface Walked extends Resolved {
  /** The first name that matched no command, with the names that would have. */
  unknown?: { name: string; available: string[] };
}

/** Walk the command tree. Flags seen before the command name are kept in `rest`. */
function walk(tree: CommandTree, argv: readonly string[]): Walked {
  const path: string[] = [];
  const rest: string[] = [];
  let node: AnyCommand | CommandTree = tree;
  let i = 0;
  for (; i < argv.length && !isCommand(node); i++) {
    const token = argv[i]!;
    if (token.startsWith("-")) {
      rest.push(token);
      const global = GLOBAL_FLAGS[camel(token.slice(2)) as GlobalName];
      if (global?.takesValue && i + 1 < argv.length) rest.push(argv[++i]!);
      continue;
    }
    const next: AnyCommand | CommandTree | undefined = Object.hasOwn(node, token) ? node[token] : undefined;
    if (!next) return { path, node, rest: [...rest, ...argv.slice(i)], unknown: { name: token, available: Object.keys(node) } };
    path.push(token);
    node = next;
  }
  return { path, node, rest: [...rest, ...argv.slice(i)] };
}

export function resolve(tree: CommandTree, argv: readonly string[]): Resolved {
  const { unknown, ...resolved } = walk(tree, argv);
  if (unknown) {
    const guess = suggest(unknown.name, unknown.available);
    const at = (name: string) => [...resolved.path, name].join(" ");
    throw new UsageError("UNKNOWN_COMMAND", `Unknown command "${at(unknown.name)}".`, {
      hint: guess ? `Did you mean "${at(guess)}"?` : `Available: ${unknown.available.join(", ")}.`,
      details: { available: unknown.available },
    });
  }
  return resolved;
}

function coerce(kind: Kind, raw: string, flag: string): unknown {
  switch (kind) {
    case "number":
      return raw.trim() !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
    case "boolean":
      return raw === "true" ? true : raw === "false" ? false : raw;
    case "object":
    case "json":
      try {
        return JSON.parse(raw);
      } catch {
        if (kind === "json") return raw;
        throw new UsageError("INVALID_JSON", `${flag} expects a JSON object, got: ${raw}`);
      }
    default:
      return raw;
  }
}

function assign(target: Record<string, unknown>, field: FieldSpec, raw: string): void {
  if (field.kind !== "array") {
    target[field.key] = coerce(field.kind, raw, field.flag);
    return;
  }
  const list = (target[field.key] ??= []) as unknown[];
  if (raw.trimStart().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return void list.push(...parsed);
    } catch {
      // not JSON: treat as a single item
    }
  }
  list.push(coerce(field.itemKind, raw, field.flag));
}

export interface Parsed {
  globals: Globals;
  values: Record<string, unknown>;
}

type Token =
  | { type: "field"; field: FieldSpec; raw: string }
  | { type: "flag"; field: FieldSpec; value: unknown }
  | { type: "global"; name: GlobalName; raw: string; on: boolean }
  | { type: "loose"; raw: string }
  | { type: "missingValue"; name: string }
  | { type: "short"; raw: string }
  | { type: "unknown"; name: string };

// A negative number such as -3 stays a positional value.
const SHORT_FLAG = /^-[A-Za-z]/;

/** Classifies tokens without failing, so the parser and the JSON-mode check read flags the same way. */
function tokenize(rest: readonly string[], byKey: ReadonlyMap<string, FieldSpec>): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (token === "--") {
      tokens.push(...rest.slice(i + 1).map((raw): Token => ({ type: "loose", raw })));
      break;
    }
    if (token === "-h") {
      tokens.push({ type: "global", name: "help", raw: "", on: true });
      continue;
    }
    if (SHORT_FLAG.test(token)) {
      tokens.push({ type: "short", raw: token });
      continue;
    }
    if (!token.startsWith("--")) {
      tokens.push({ type: "loose", raw: token });
      continue;
    }

    const eq = token.indexOf("=");
    const name = token.slice(2, eq === -1 ? undefined : eq);
    const inline = eq === -1 ? undefined : token.slice(eq + 1);
    const take = (): string | undefined => inline ?? (i + 1 < rest.length ? rest[++i] : undefined);

    const field = byKey.get(camel(name)) ?? byKey.get(name);
    const negated = name.startsWith("no-") ? byKey.get(camel(name.slice(3))) : undefined;
    const globalName = camel(name);
    if (field?.kind === "boolean") {
      tokens.push({ type: "flag", field, value: inline === undefined ? true : coerce("boolean", inline, token) });
    } else if (field) {
      const raw = take();
      tokens.push(raw === undefined ? { type: "missingValue", name } : { type: "field", field, raw });
    } else if (negated?.kind === "boolean") {
      tokens.push({ type: "flag", field: negated, value: false });
    } else if (Object.hasOwn(GLOBAL_FLAGS, globalName)) {
      const global = globalName as GlobalName;
      const takesValue = GLOBAL_FLAGS[global].takesValue;
      const raw = takesValue ? take() : inline;
      if (takesValue && raw === undefined) tokens.push({ type: "missingValue", name });
      else tokens.push({ type: "global", name: global, raw: raw ?? "", on: raw !== "false" });
    } else {
      tokens.push({ type: "unknown", name });
    }
  }
  return tokens;
}

const validFlags = (fields: readonly FieldSpec[]): string[] => [
  ...fields.map((f) => f.flag),
  ...Object.keys(GLOBAL_FLAGS).map((g) => `--${kebab(g)}`),
];

function unknownFlag(message: string, guesses: readonly string[], valid: readonly string[], more = ""): UsageError {
  const hint = guesses.length ? `Did you mean ${guesses.join(" or ")}?` : `Valid flags: ${valid.join(", ")}.`;
  return new UsageError("UNKNOWN_FLAG", message, { hint: hint + more, details: { valid } });
}

function parseArgs(
  rest: readonly string[],
  fields: readonly FieldSpec[],
  positionals: readonly string[],
  label: string,
): Parsed {
  const globals: Globals = { help: false, schema: false, yes: false, dryRun: false, version: false };
  const values: Record<string, unknown> = {};
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const loose: string[] = [];

  for (const token of tokenize(rest, byKey)) {
    switch (token.type) {
      case "loose":
        loose.push(token.raw);
        break;
      case "flag":
        values[token.field.key] = token.value;
        break;
      case "field":
        assign(values, token.field, token.raw);
        break;
      case "global":
        if (token.name === "input") globals.input = token.raw;
        else if (token.name === "fields") globals.fields = token.raw.split(",").map((f) => f.trim()).filter(Boolean);
        else if (token.name !== "json") globals[token.name] = token.on;
        break;
      case "missingValue":
        throw new UsageError("MISSING_VALUE", `--${token.name} expects a value.`);
      case "short": {
        const valid = validFlags(fields);
        const initial = `--${token.raw[1]!.toLowerCase()}`;
        throw unknownFlag(
          `Unknown flag ${token.raw} for "${label}"; only long flags are accepted.`,
          valid.filter((flag) => flag.startsWith(initial)),
          valid,
          " To pass a value that starts with a dash, put it after --.",
        );
      }
      case "unknown": {
        const valid = validFlags(fields);
        const guess = suggest(`--${token.name}`, valid);
        throw unknownFlag(`Unknown flag --${token.name} for "${label}".`, guess ? [guess] : [], valid);
      }
    }
  }

  for (const [index, raw] of loose.entries()) {
    const key = positionals[Math.min(index, positionals.length - 1)];
    const field = key === undefined ? undefined : byKey.get(key);
    if (!field || (index >= positionals.length && field.kind !== "array")) {
      throw new UsageError("UNEXPECTED_ARGUMENT", `Unexpected argument "${raw}" for "${label}".`, {
        hint: positionals.length
          ? `"${label}" takes ${positionals.length} positional argument(s): ${positionals.join(", ")}. Quote values containing spaces.`
          : `"${label}" takes no positional arguments; pass values as flags.`,
      });
    }
    assign(values, field, raw);
  }

  return { globals, values };
}

export interface CommandLine {
  readonly fields: readonly FieldSpec[];
  readonly positionals: readonly string[];
  /** Flags and positionals after the command path. `label` names the command in error messages. */
  parse(argv: readonly string[], label: string): Parsed;
  /** The shortest flags and positionals that parse back to `input`; flags equal to their default are left out. */
  render(input: Readonly<Record<string, unknown>>): string[];
  /** `prefix` is the CLI name followed by the command path. */
  usage(prefix: readonly string[]): string;
  /** Quoted so a caller can paste it into a shell as is. */
  show(prefix: readonly string[], input: Readonly<Record<string, unknown>>): string;
  /** The flag an input key is spelled as, or the key itself when it is not a field. */
  flagOf(key: string): string;
}

const isDefault = (field: FieldSpec, value: unknown): boolean =>
  field.default !== undefined && JSON.stringify(field.default) === JSON.stringify(value);

// A json-kind value is parsed as JSON when it can be, so a string must be rendered quoted to come back a string.
const text = (kind: Kind, value: unknown): string =>
  typeof value === "string" && kind !== "json" ? value : JSON.stringify(value);

function spell(field: FieldSpec, value: unknown): string[] {
  if (field.kind !== "array" || !Array.isArray(value)) return [text(field.kind, value)];
  const items = value.map((item) => text(field.itemKind, item));
  // Parsing spreads a value that reads as a JSON array, and an empty array would otherwise leave no argument, so both are passed whole as one.
  const whole = items.length === 0 || items.some((item) => item.trimStart().startsWith("["));
  return whole ? [JSON.stringify(value)] : items;
}

function build(fields: readonly FieldSpec[], positionals: readonly string[], destructive: boolean): CommandLine {
  const byKey = new Map(fields.map((f) => [f.key, f]));

  function render(input: Readonly<Record<string, unknown>>): string[] {
    const argv: string[] = [];
    const placed = new Set<string>();
    for (const key of positionals) {
      const value = input[key];
      if (value === undefined) break;
      const field = byKey.get(key);
      if (!field) break;
      const items = spell(field, value);
      // Parsing reads a leading dash as a flag, so from here on values go in flag form.
      if (items.some((item) => item.startsWith("-"))) break;
      argv.push(...items);
      placed.add(key);
    }
    for (const field of fields) {
      const value = input[field.key];
      if (value === undefined || placed.has(field.key) || isDefault(field, value)) continue;
      if (typeof value === "boolean") argv.push(value ? field.flag : `--no-${field.flag.slice(2)}`);
      else for (const item of spell(field, value)) argv.push(field.flag, item);
    }
    if (destructive) argv.push("--yes");
    return argv;
  }

  return {
    fields,
    positionals,
    parse: (argv, label) => parseArgs(argv, fields, positionals, label),
    render,
    usage(prefix) {
      const args = positionals.map((key) => {
        const field = byKey.get(key);
        const label = field?.kind === "array" ? `${key}...` : key;
        return field?.required ? `<${label}>` : `[${label}]`;
      });
      return [...prefix, ...args, "[flags]"].join(" ");
    },
    flagOf: (key) => byKey.get(key)?.flag ?? key,
    show: (prefix, input) => [...prefix, ...render(input)].map(shellQuote).join(" "),
  };
}

export const GROUP_LINE: CommandLine = build([], [], false);

const cache = new WeakMap<AnyCommand, CommandLine>();

export function commandLineOf(command: AnyCommand): CommandLine {
  let line = cache.get(command);
  if (!line) {
    line = build(fieldsFrom(command), command.positionals ?? [], effectOf(command) === "destructive");
    cache.set(command, line);
  }
  return line;
}

/** Read without failing, so an error in the Command Line can still be shown as an Envelope. */
export function wantsJson(tree: CommandTree, argv: readonly string[]): boolean {
  const { node, rest } = walk(tree, argv);
  const fields = isCommand(node) ? commandLineOf(node).fields : [];
  let json = false;
  for (const token of tokenize(rest, new Map(fields.map((f) => [f.key, f])))) {
    if (token.type === "global" && token.name === "json") json = token.on;
  }
  return json;
}
