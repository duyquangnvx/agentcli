import { type AnyCommand, type CommandTree, effectOf, inputOf, isCommand } from "./command.ts";
import { type CliError, frameworkError } from "./errors.ts";
import { type FieldSpec, fieldsFrom, type Kind, kebab } from "./schema.ts";

/** Flags the framework owns. Input schemas may not use these keys. */
export const GLOBAL_FLAGS = {
  help: {
    takesValue: false,
    description: "Show help for the CLI or a command",
  },
  schema: {
    takesValue: false,
    description: "Print commands with input/output JSON Schema",
  },
  json: {
    takesValue: false,
    description: "Print JSON: data on stdout, errors on stderr (default when stdout is not a TTY)",
  },
  input: {
    takesValue: true,
    description: "Whole input as JSON: inline, @file, or - for stdin. Flags override it",
  },
  fields: {
    takesValue: true,
    description:
      "Comma-separated dot-paths to keep in the result, checked against the output schema (not checked in a dry run)",
  },
  yes: { takesValue: false, description: "Confirm a destructive command" },
  dryRun: {
    takesValue: false,
    description: "Show what a write or destructive command would change, without changing it",
  },
  version: { takesValue: false, description: "Print the version" },
} as const;

export type GlobalName = keyof typeof GLOBAL_FLAGS;

export const isGlobalName = (name: string): name is GlobalName => Object.hasOwn(GLOBAL_FLAGS, name);

type SwitchName = {
  [K in GlobalName]: (typeof GLOBAL_FLAGS)[K]["takesValue"] extends false ? K : never;
}[GlobalName];

/** `json` is only whether `--json` was passed; wantsJson decides the mode before parsing. */
export type Globals = Record<SwitchName, boolean> & {
  input?: string;
  fields?: string[];
};

/** The global flags a continuing call keeps, so it reads like the call it continues. */
export type Carried = Readonly<Pick<Globals, "json" | "fields">>;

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

const SWITCH_VALUES: readonly string[] = ["true", "false"];

const spelledLong = (token: string): string => (token === "-h" ? "--help" : token);

export const HELP_COMMAND = "help";

/** `help` at the top of the tree reads as `--help`, unless the tree has its own `help`. */
export const hasHelpAlias = (tree: CommandTree): boolean => !Object.hasOwn(tree, HELP_COMMAND);

/** A global flag before the command path, read against the token typed after it and spelled so the tokens after the path cannot change its reading. */
function leadingFlag(token: string, following: string | undefined): string[] {
  const name = camel(token.slice(2));
  if (!isGlobalName(name) || following === undefined) return [token];
  if (GLOBAL_FLAGS[name].takesValue || SWITCH_VALUES.includes(following)) return [token, following];
  return [`${token}=true`];
}

/** Walk the command tree. Flags seen before the command name are kept in `rest`. */
function walk(tree: CommandTree, argv: readonly string[]): Walked {
  const path: string[] = [];
  const rest: string[] = [];
  let node: AnyCommand | CommandTree = tree;
  let aliasOpen = hasHelpAlias(tree);
  let i = 0;
  for (; i < argv.length && !isCommand(node); i++) {
    const token = itemAt(argv, i);
    if (token.startsWith("-")) {
      const tokens = leadingFlag(spelledLong(token), argv[i + 1]);
      rest.push(...tokens);
      i += tokens.length - 1;
      continue;
    }
    const readsAsHelp = aliasOpen && token === HELP_COMMAND;
    aliasOpen = false;
    if (readsAsHelp) {
      rest.push("--help=true");
      continue;
    }
    const next: AnyCommand | CommandTree | undefined = Object.hasOwn(node, token)
      ? node[token]
      : undefined;
    if (!next)
      return {
        path,
        node,
        rest: [...rest, ...argv.slice(i)],
        unknown: { name: token, available: Object.keys(node) },
      };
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
    throw frameworkError("UNKNOWN_COMMAND", `Unknown command "${at(unknown.name)}".`, {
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

/** A flag's value splits on commas; a positional's does not, see ADR 0008. */
function assign(
  target: Record<string, unknown>,
  field: FieldSpec,
  raw: string,
  from: "flag" | "positional",
): void {
  if (field.kind !== "array") {
    target[field.key] = coerce(field.kind, raw, field.flag);
    return;
  }
  target[field.key] ??= [];
  const list = target[field.key] as unknown[];
  if (raw.trimStart().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return void list.push(...parsed);
    } catch {
      // not JSON: treat as a single item
    }
  }
  const items =
    from === "flag" && splitsOnCommas(field) ? raw.split(",").map((item) => item.trim()) : [raw];
  list.push(...items.map((item) => coerce(field.itemKind, item, field.flag)));
}

export interface Parsed {
  readonly globals: Readonly<Globals>;
  readonly values: Readonly<Record<string, unknown>>;
}

type Token =
  | { type: "field"; field: FieldSpec; raw: string }
  | { type: "flag"; field: FieldSpec; value: unknown }
  | { type: "global"; name: GlobalName; raw: string; on: boolean }
  | { type: "loose"; raw: string }
  | { type: "missingValue"; name: string }
  | { type: "short"; raw: string }
  | { type: "switchValue"; flag: string; raw: string }
  | { type: "unknown"; name: string };

// A negative number such as -3 stays a positional value.
const SHORT_FLAG = /^-[A-Za-z]/;

/** Classifies tokens without failing, so the parser and the JSON-mode check read flags the same way. */
function tokenize(rest: readonly string[], byKey: ReadonlyMap<string, FieldSpec>): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < rest.length; i++) {
    const token = itemAt(rest, i);
    if (token === "--") {
      tokens.push(...rest.slice(i + 1).map((raw): Token => ({ type: "loose", raw })));
      break;
    }
    const flag = spelledLong(token);
    if (SHORT_FLAG.test(flag)) tokens.push({ type: "short", raw: flag });
    else if (!flag.startsWith("--")) tokens.push({ type: "loose", raw: flag });
    else {
      const following = rest[i + 1];
      const long = longFlag(flag, following, byKey);
      if (long.tookNext) i++;
      tokens.push(...long.tokens);
    }
  }
  return tokens;
}

interface LongFlag {
  tokens: Token[];
  tookNext: boolean;
}

/** Reads one `--name` or `--name=value` token; `following` is the token after it, taken when the flag needs a value or is a `true` or `false` after a switch. */
function longFlag(
  token: string,
  following: string | undefined,
  byKey: ReadonlyMap<string, FieldSpec>,
): LongFlag {
  const eq = token.indexOf("=");
  const name = token.slice(2, eq === -1 ? undefined : eq);
  const inline = eq === -1 ? undefined : token.slice(eq + 1);
  const valued = (make: (raw: string) => Token): LongFlag => {
    const raw = inline ?? following;
    if (raw === undefined) return { tokens: [{ type: "missingValue", name }], tookNext: false };
    return { tokens: [make(raw)], tookNext: inline === undefined };
  };
  const done = (t: Token): LongFlag => ({ tokens: [t], tookNext: false });
  const switched = (t: Token, flag: string): LongFlag =>
    inline === undefined && following !== undefined && SWITCH_VALUES.includes(following)
      ? { tokens: [t, { type: "switchValue", flag, raw: following }], tookNext: true }
      : done(t);

  const field = byKey.get(camel(name)) ?? byKey.get(name);
  const negated = name.startsWith("no-") ? byKey.get(camel(name.slice(3))) : undefined;
  const globalName = camel(name);
  if (field?.kind === "boolean") {
    const value = inline === undefined ? true : coerce("boolean", inline, token);
    return switched({ type: "flag", field, value }, field.flag);
  }
  if (field) return valued((raw) => ({ type: "field", field, raw }));
  if (negated?.kind === "boolean")
    return switched({ type: "flag", field: negated, value: false }, negated.flag);
  if (!isGlobalName(globalName)) return done({ type: "unknown", name });
  if (GLOBAL_FLAGS[globalName].takesValue) {
    return valued((raw) => ({ type: "global", name: globalName, raw, on: raw !== "false" }));
  }
  return switched(
    { type: "global", name: globalName, raw: inline ?? "", on: inline !== "false" },
    `--${kebab(globalName)}`,
  );
}

const validFlags = (fields: readonly FieldSpec[]): string[] => [
  ...fields.map((f) => f.flag),
  ...Object.keys(GLOBAL_FLAGS).map((g) => `--${kebab(g)}`),
];

function unknownFlag(
  message: string,
  guesses: readonly string[],
  valid: readonly string[],
  more = "",
): CliError {
  const hint = guesses.length
    ? `Did you mean ${guesses.join(" or ")}?`
    : `Valid flags: ${valid.join(", ")}.`;
  return frameworkError("UNKNOWN_FLAG", message, {
    hint: hint + more,
    details: { valid },
  });
}

function setGlobal(globals: Globals, token: Extract<Token, { type: "global" }>): void {
  if (token.name === "input") globals.input = token.raw;
  else if (token.name === "fields")
    globals.fields = token.raw
      .split(",")
      .map((f) => f.trim())
      .filter(Boolean);
  else globals[token.name] = token.on;
}

interface Kinds {
  readonly destructive: boolean;
  readonly list: boolean;
}

interface Synonym {
  readonly typed: readonly string[];
  readonly flag: string;
  readonly more?: string;
  readonly when: (kinds: Kinds) => boolean;
}

const SYNONYMS: readonly Synonym[] = [
  {
    typed: ["--output", "--format", "-o"],
    flag: "--json",
    more: " Piped output is already JSON.",
    when: () => true,
  },
  { typed: ["--force", "-f", "--confirm"], flag: "--yes", when: (kinds) => kinds.destructive },
  {
    typed: ["--per-page", "--page-size", "--max", "--count", "-n"],
    flag: "--limit",
    when: (kinds) => kinds.list,
  },
];

const synonymOf = (typed: string, kinds: Kinds) =>
  SYNONYMS.find((synonym) => synonym.typed.includes(typed) && synonym.when(kinds));

function rejectFlag(
  token: Extract<Token, { type: "short" | "unknown" }>,
  fields: readonly FieldSpec[],
  kinds: Kinds,
  label: string,
): CliError {
  const valid = validFlags(fields);
  if (token.type === "short") {
    const synonym = synonymOf(token.raw, kinds);
    const initial = `--${token.raw.slice(1, 2).toLowerCase()}`;
    return unknownFlag(
      `Unknown flag ${token.raw} for "${label}"; only long flags are accepted.`,
      synonym ? [synonym.flag] : valid.filter((flag) => flag.startsWith(initial)),
      valid,
      `${synonym?.more ?? ""} To pass a value that starts with a dash, put it after --.`,
    );
  }
  const typed = `--${token.name}`;
  const guess = suggest(typed, valid);
  const synonym = synonymOf(typed, kinds);
  return unknownFlag(
    `Unknown flag ${typed} for "${label}".`,
    [guess, synonym?.flag].filter((flag) => flag !== undefined),
    valid,
    guess ? undefined : synonym?.more,
  );
}

function parseArgs(
  rest: readonly string[],
  fields: readonly FieldSpec[],
  positionals: readonly string[],
  kinds: Kinds,
  label: string,
): Parsed {
  const globals: Globals = {
    help: false,
    schema: false,
    json: false,
    yes: false,
    dryRun: false,
    version: false,
  };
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
        assign(values, token.field, token.raw, "flag");
        break;
      case "global":
        setGlobal(globals, token);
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
        throw rejectFlag(token, fields, kinds, label);
    }
  }

  for (const [index, raw] of loose.entries()) {
    const key = positionals[Math.min(index, positionals.length - 1)];
    const field = key === undefined ? undefined : byKey.get(key);
    if (!field || (index >= positionals.length && field.kind !== "array")) {
      throw frameworkError("UNEXPECTED_ARGUMENT", `Unexpected argument "${raw}" for "${label}".`, {
        hint: positionals.length
          ? `"${label}" takes ${positionals.length} positional argument(s): ${positionals.join(", ")}. Quote values containing spaces.`
          : `"${label}" takes no positional arguments; pass values as flags.`,
      });
    }
    assign(values, field, raw, "positional");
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
  show(
    prefix: readonly string[],
    input: Readonly<Record<string, unknown>>,
    carried?: Carried,
  ): string;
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
  // Parsing spreads a value that reads as a JSON array, splits a flag on commas and trims its items, and an empty array would otherwise leave no argument, so these are passed whole as one.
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
): { argv: string[]; placed: Set<string> } {
  const argv: string[] = [];
  const placed = new Set<string>();
  for (const key of positionals) {
    const value = input[key];
    const field = byKey.get(key);
    if (value === undefined || !field) break;
    const items = spell(field, value);
    // Parsing reads a leading dash as a flag, so from here on values go in flag form.
    if (items.some((item) => item.startsWith("-"))) break;
    argv.push(...items);
    placed.add(key);
  }
  return { argv, placed };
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

function renderCarried(carried: Carried | undefined): string[] {
  return [
    ...(carried?.fields?.length ? ["--fields", carried.fields.join(",")] : []),
    ...(carried?.json ? ["--json"] : []),
  ];
}

function build(
  fields: readonly FieldSpec[],
  positionals: readonly string[],
  kinds: Kinds,
): CommandLine {
  const byKey = new Map(fields.map((f) => [f.key, f]));

  function render(input: Readonly<Record<string, unknown>>): string[] {
    const leading = renderPositionals(input, positionals, byKey);
    const rest = fields.filter((field) => !leading.placed.has(field.key));
    return [...leading.argv, ...renderFlags(input, rest), ...(kinds.destructive ? ["--yes"] : [])];
  }

  return {
    fields,
    positionals,
    parse: (argv, label) => parseArgs(argv, fields, positionals, kinds, label),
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
    show: (prefix, input, carried) =>
      [...prefix, ...render(input), ...renderCarried(carried)].map(shellQuote).join(" "),
  };
}

export const GROUP_LINE: CommandLine = build([], [], { destructive: false, list: false });

const cache = new WeakMap<AnyCommand, CommandLine>();

export function commandLineOf(command: AnyCommand): CommandLine {
  let line = cache.get(command);
  if (!line) {
    line = build(fieldsFrom(inputOf(command)), command.positionals ?? [], {
      destructive: effectOf(command) === "destructive",
      list: command.list !== undefined,
    });
    cache.set(command, line);
  }
  return line;
}

/** Read without failing, so an error in the Command Line can still be shown as an Error Line. */
export function wantsJson(tree: CommandTree, argv: readonly string[]): boolean {
  const { node, rest } = walk(tree, argv);
  const fields = isCommand(node) ? commandLineOf(node).fields : [];
  let json = false;
  for (const token of tokenize(rest, new Map(fields.map((f) => [f.key, f])))) {
    if (token.type === "global" && token.name === "json") json = token.on;
  }
  return json;
}

const camel = (s: string): string => s.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`No item at index ${index} of ${items.length}.`);
  return item;
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(
        Math.min(
          itemAt(prev, j) + 1,
          itemAt(row, j - 1) + 1,
          itemAt(prev, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    prev = row;
  }
  return itemAt(prev, b.length);
}

/** Closest candidate within a small edit distance, for "did you mean" hints. */
function suggest(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(input.length / 3)) + 1;
  for (const candidate of candidates) {
    const d = distance(input, candidate);
    if (d < bestDistance) [best, bestDistance] = [candidate, d];
  }
  return best;
}
