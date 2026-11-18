import { type AnyCommand, type CommandTree, isCommand } from "./command.ts";
import type { Compiled } from "./compile.ts";
import { type CliError, frameworkError } from "./errors.ts";
import { type FieldSpec, type Kind, kebab } from "./schema.ts";

/** Flags the framework owns on every command. Input schemas may not use these keys. */
export const GLOBAL_FLAGS = {
  json: {
    takesValue: false,
    description: "Print JSON: data on stdout, errors on stderr (default when stdout is not a TTY)",
  },
} as const;

type GlobalName = keyof typeof GLOBAL_FLAGS;

const isGlobalName = (name: string): name is GlobalName => Object.hasOwn(GLOBAL_FLAGS, name);

export interface Parsed {
  /** The input fields' values. `--json` is read before parsing, by `wantsJson`. */
  readonly values: Readonly<Record<string, unknown>>;
}

export interface Resolved {
  readonly path: readonly string[];
  readonly node: AnyCommand | CommandTree;
  /** The words after the command path, with any flags typed before it. */
  readonly rest: readonly string[];
}

interface Walked extends Resolved {
  /** The first name that matched no command, with the names that would have. */
  readonly unknown?: { readonly name: string; readonly available: readonly string[] };
}

const SWITCH_VALUES: readonly string[] = ["true", "false"];

const camel = (s: string): string => s.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** A global flag before the command path, spelled so the words after the path cannot change its reading. */
function leadingFlag(word: string, following: string | undefined): string[] {
  const name = camel(word.slice(2));
  if (!isGlobalName(name) || following === undefined) return [word];
  if (GLOBAL_FLAGS[name].takesValue || SWITCH_VALUES.includes(following)) return [word, following];
  return [`${word}=true`];
}

function walk(tree: CommandTree, argv: readonly string[]): Walked {
  const path: string[] = [];
  const rest: string[] = [];
  let node: AnyCommand | CommandTree = tree;
  let i = 0;
  for (; i < argv.length && !isCommand(node); i++) {
    const word = itemAt(argv, i);
    if (word.startsWith("-")) {
      const words = leadingFlag(word, argv[i + 1]);
      rest.push(...words);
      i += words.length - 1;
      continue;
    }
    const next: AnyCommand | CommandTree | undefined = Object.hasOwn(node, word)
      ? node[word]
      : undefined;
    if (!next) {
      return {
        path,
        node,
        rest: [...rest, ...argv.slice(i)],
        unknown: { name: word, available: Object.keys(node) },
      };
    }
    path.push(word);
    node = next;
  }
  return { path, node, rest: [...rest, ...argv.slice(i)] };
}

/** The command the words name, or the group they stop at. */
export function resolve(tree: CommandTree, argv: readonly string[], cliName: string): Resolved {
  const { unknown, ...resolved } = walk(tree, argv);
  if (unknown) {
    const at = [cliName, ...resolved.path, unknown.name].join(" ");
    throw frameworkError("UNKNOWN_COMMAND", `Unknown command "${at}".`, {
      hint: `Available: ${unknown.available.join(", ")}.`,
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
      if (raw === "true") return true;
      if (raw === "false") return false;
      return raw;
    case "object":
    case "json":
      try {
        return JSON.parse(raw);
      } catch (error) {
        if (kind === "json") return raw;
        throw frameworkError("INVALID_JSON", `${flag} expects a JSON object, got: ${raw}`, {
          cause: error,
        });
      }
    default:
      return raw;
  }
}

// An object or JSON item is written as JSON, where a comma is syntax rather than a separator.
const splitsOnCommas = (field: FieldSpec): boolean =>
  field.itemKind !== "object" && field.itemKind !== "json";

const parsedJsonArray = (raw: string): unknown[] | undefined => {
  if (!raw.trimStart().startsWith("[")) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined; // Not JSON: the value is a single item.
  }
};

/** The value `raw` gives `field`, added to what earlier words gave it. A flag's value splits on commas; a positional's does not (ADR 0008). */
function assigned(
  field: FieldSpec,
  raw: string,
  earlier: unknown,
  from: "flag" | "positional",
): unknown {
  if (field.kind !== "array") return coerce(field.kind, raw, field.flag);
  const list = Array.isArray(earlier) ? earlier : [];
  const whole = parsedJsonArray(raw);
  if (whole) return [...list, ...whole];
  const items =
    from === "flag" && splitsOnCommas(field) ? raw.split(",").map((item) => item.trim()) : [raw];
  return [...list, ...items.map((item) => coerce(field.itemKind, item, field.flag))];
}

type Token =
  | { readonly type: "field"; readonly field: FieldSpec; readonly raw: string }
  | { readonly type: "flag"; readonly field: FieldSpec; readonly value: unknown }
  | { readonly type: "global"; readonly name: GlobalName; readonly on: boolean }
  | { readonly type: "loose"; readonly raw: string }
  | { readonly type: "missingValue"; readonly name: string }
  | { readonly type: "short"; readonly raw: string }
  | { readonly type: "switchValue"; readonly flag: string; readonly raw: string }
  | { readonly type: "unknown"; readonly name: string };

// A negative number such as -3 stays a positional value.
const SHORT_FLAG = /^-[A-Za-z]/;

/** Classifies words without failing, so the parser and `wantsJson` read flags the same way. */
function tokenize(rest: readonly string[], byKey: ReadonlyMap<string, FieldSpec>): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = itemAt(rest, i);
    if (word === "--") {
      tokens.push(...rest.slice(i + 1).map((raw): Token => ({ type: "loose", raw })));
      break;
    }
    if (SHORT_FLAG.test(word)) tokens.push({ type: "short", raw: word });
    else if (!word.startsWith("--")) tokens.push({ type: "loose", raw: word });
    else {
      const long = longFlag(word, rest[i + 1], byKey);
      if (long.tookNext) i++;
      tokens.push(...long.tokens);
    }
  }
  return tokens;
}

interface LongFlag {
  readonly tokens: Token[];
  readonly tookNext: boolean;
}

/** Reads one `--name` or `--name=value`; `following` is the next word, taken when the flag needs a value or is a `true` or `false` after a switch. */
function longFlag(
  word: string,
  following: string | undefined,
  byKey: ReadonlyMap<string, FieldSpec>,
): LongFlag {
  const eq = word.indexOf("=");
  const name = word.slice(2, eq === -1 ? undefined : eq);
  const inline = eq === -1 ? undefined : word.slice(eq + 1);
  const valued = (make: (raw: string) => Token): LongFlag => {
    const raw = inline ?? following;
    if (raw === undefined) return { tokens: [{ type: "missingValue", name }], tookNext: false };
    return { tokens: [make(raw)], tookNext: inline === undefined };
  };
  const done = (token: Token): LongFlag => ({ tokens: [token], tookNext: false });
  const switched = (token: Token, flag: string): LongFlag =>
    inline === undefined && following !== undefined && SWITCH_VALUES.includes(following)
      ? { tokens: [token, { type: "switchValue", flag, raw: following }], tookNext: true }
      : done(token);

  const field = byKey.get(camel(name)) ?? byKey.get(name);
  const negated = name.startsWith("no-") ? byKey.get(camel(name.slice(3))) : undefined;
  const globalName = camel(name);
  if (field?.kind === "boolean") {
    const value = inline === undefined ? true : coerce("boolean", inline, word);
    return switched({ type: "flag", field, value }, field.flag);
  }
  if (field) return valued((raw) => ({ type: "field", field, raw }));
  if (negated?.kind === "boolean") {
    return switched({ type: "flag", field: negated, value: false }, negated.flag);
  }
  if (!isGlobalName(globalName)) return done({ type: "unknown", name });
  return switched({ type: "global", name: globalName, on: inline !== "false" }, `--${name}`);
}

const validFlags = (fields: readonly FieldSpec[]): string[] => [
  ...fields.map((field) => field.flag),
  ...Object.keys(GLOBAL_FLAGS).map((name) => `--${kebab(name)}`),
];

function rejectFlag(
  token: Extract<Token, { type: "short" | "unknown" }>,
  fields: readonly FieldSpec[],
  label: string,
): CliError {
  const valid = validFlags(fields);
  const flags = `Valid flags: ${valid.join(", ")}.`;
  if (token.type === "short") {
    return frameworkError(
      "UNKNOWN_FLAG",
      `Unknown flag ${token.raw} for "${label}"; only long flags are accepted.`,
      {
        hint: `${flags} To pass a value that starts with a dash, put it after --.`,
        details: { valid },
      },
    );
  }
  return frameworkError("UNKNOWN_FLAG", `Unknown flag --${token.name} for "${label}".`, {
    hint: flags,
    details: { valid },
  });
}

function unexpected(raw: string, positionals: readonly string[], label: string): CliError {
  return frameworkError("UNEXPECTED_ARGUMENT", `Unexpected argument "${raw}" for "${label}".`, {
    hint: positionals.length
      ? `"${label}" takes ${positionals.length} positional argument(s): ${positionals.join(", ")}. Quote values containing spaces.`
      : `"${label}" takes no positional arguments; pass values as flags.`,
  });
}

/** The flags and positionals after the command path; `label` names the command in errors. */
export function parse(command: Compiled, rest: readonly string[], label: string): Parsed {
  const { fields, positionals } = command;
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const values: Record<string, unknown> = {};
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
        values[token.field.key] = assigned(token.field, token.raw, values[token.field.key], "flag");
        break;
      case "global":
        break;
      case "missingValue":
        throw frameworkError("MISSING_VALUE", `--${token.name} expects a value.`);
      case "switchValue":
        throw frameworkError(
          "UNEXPECTED_ARGUMENT",
          `Unexpected argument "${token.raw}" for "${label}".`,
          { hint: `${token.flag} takes no value: write ${token.flag}, or ${token.flag}=false.` },
        );
      case "short":
      case "unknown":
        throw rejectFlag(token, fields, label);
    }
  }

  for (const [index, raw] of loose.entries()) {
    const key = positionals[Math.min(index, positionals.length - 1)];
    const field = key === undefined ? undefined : byKey.get(key);
    if (!field || (index >= positionals.length && field.kind !== "array")) {
      throw unexpected(raw, positionals, label);
    }
    values[field.key] = assigned(field, raw, values[field.key], "positional");
  }

  return { values };
}

/** Whether `--json` asks for JSON output, read without failing so a usage error can still print as JSON. */
export function wantsJson(
  tree: CommandTree,
  argv: readonly string[],
  fieldsOf: (path: readonly string[]) => readonly FieldSpec[],
): boolean {
  const { path, node, rest } = walk(tree, argv);
  const fields = isCommand(node) ? fieldsOf(path) : [];
  let json = false;
  for (const token of tokenize(rest, new Map(fields.map((field) => [field.key, field])))) {
    if (token.type === "global" && token.name === "json") json = token.on;
  }
  return json;
}

const isDefault = (field: FieldSpec, value: unknown): boolean =>
  field.default !== undefined && JSON.stringify(field.default) === JSON.stringify(value);

// A json-kind value is parsed as JSON when it can be, so a string must be rendered quoted to come back a string.
const text = (kind: Kind, value: unknown): string =>
  typeof value === "string" && kind !== "json" ? value : JSON.stringify(value);

function spell(field: FieldSpec, value: unknown): string[] {
  if (field.kind !== "array" || !Array.isArray(value)) return [text(field.kind, value)];
  const items = value.map((item) => text(field.itemKind, item));
  // Parsing spreads a value that reads as a JSON array, splits a flag on commas and trims its items, and an empty array would leave no word, so these are passed whole.
  const survivesSplit = (item: string) =>
    !splitsOnCommas(field) || (!item.includes(",") && item === item.trim());
  const whole =
    items.length === 0 ||
    items.some((item) => item.trimStart().startsWith("[") || !survivesSplit(item));
  return whole ? [JSON.stringify(value)] : items;
}

function renderPositionals(
  input: Readonly<Record<string, unknown>>,
  positionals: readonly string[],
  byKey: ReadonlyMap<string, FieldSpec>,
): { readonly words: string[]; readonly placed: ReadonlySet<string> } {
  const words: string[] = [];
  const placed = new Set<string>();
  for (const key of positionals) {
    const value = input[key];
    const field = byKey.get(key);
    if (value === undefined || !field) break;
    const items = spell(field, value);
    // Parsing reads a leading dash as a flag, so from here on values go in flag form.
    if (items.some((item) => item.startsWith("-"))) break;
    words.push(...items);
    placed.add(key);
  }
  return { words, placed };
}

function renderFlags(
  input: Readonly<Record<string, unknown>>,
  fields: readonly FieldSpec[],
): string[] {
  return fields.flatMap((field) => {
    const value = input[field.key];
    if (value === undefined || isDefault(field, value)) return [];
    if (typeof value === "boolean") return [value ? field.flag : `--no-${field.flag.slice(2)}`];
    return spell(field, value).flatMap((item) => [field.flag, item]);
  });
}

/** The shortest flags and positionals that parse back to `input`; values equal to their default are left out. */
export function render(command: Compiled, input: Readonly<Record<string, unknown>>): string[] {
  const byKey = new Map(command.fields.map((field) => [field.key, field]));
  const leading = renderPositionals(input, command.positionals, byKey);
  const rest = command.fields.filter((field) => !leading.placed.has(field.key));
  return [...leading.words, ...renderFlags(input, rest)];
}

function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`No item at index ${index} of ${items.length}.`);
  return item;
}
