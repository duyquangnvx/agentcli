import { inspect, isDeepStrictEqual } from "node:util";

import type { z } from "zod";

import { type Command, type CommandTree, isCommand } from "./command.ts";
import {
  CONFIRM,
  type Compiled,
  GLOBAL_FLAGS,
  type GlobalName,
  type InputField,
  type OptionName,
  type Refusal,
  type SwitchName,
} from "./compile.ts";
import { BUG_HINT, CliError, frameworkError } from "./errors.ts";
import { jsonOrUndefined, parseJson } from "./internal/json.ts";
import { type FieldSpec, type Kind, kebab } from "./schema.ts";
import { fieldSchema } from "./shape.ts";

const isGlobalName = (name: string): name is GlobalName => Object.hasOwn(GLOBAL_FLAGS, name);

const isOptionName = (name: GlobalName): name is OptionName => GLOBAL_FLAGS[name].takesValue;

const isConfirm = (field: InputField): boolean =>
  field.owner === "framework" && field.key === CONFIRM;

/** A boolean field is a switch, `--name` or `--no-name`; `--confirm` always takes the Target's value, whatever its type. */
const isSwitch = (field: InputField): boolean => field.kind === "boolean" && !isConfirm(field);

/** What the parser reads words against: a command's fields and the global flags it takes. */
export type Grammar = Pick<Compiled, "fields" | "positionals" | "globals" | "refused">;

/** A group of commands takes no input, only the global flags. */
export const GROUP_GRAMMAR: Grammar = {
  fields: [],
  positionals: [],
  globals: ["help", "schema", "json", "version"],
  refused: [],
};

export interface Parsed {
  /** The input fields' values. `--json` is read before parsing, by `switchedOn`. */
  readonly values: Readonly<Record<string, unknown>>;
  /** The global switches the words turned on. */
  readonly switches: ReadonlySet<SwitchName>;
  /** The values of the global flags that take one, such as `--input`. */
  readonly options: Readonly<Partial<Record<OptionName, string>>>;
}

export interface Resolved {
  readonly path: readonly string[];
  readonly node: Command | CommandTree;
  /** The words after the command path, with any flags typed before it. */
  readonly rest: readonly string[];
}

interface Walked extends Resolved {
  /** The first name that matched no command, with the names that would have. */
  readonly unknown?: { readonly name: string; readonly available: readonly string[] };
}

const SWITCH_VALUES: readonly string[] = ["true", "false"];

const spelledLong = (word: string): string => (word === "-h" ? "--help" : word);

const HELP_COMMAND = "help";

/** `help` as the first name reads as `--help`, unless the tree has its own `help`. */
export const hasHelpAlias = (tree: CommandTree): boolean => !Object.hasOwn(tree, HELP_COMMAND);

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
  let node: Command | CommandTree = tree;
  let aliasOpen = hasHelpAlias(tree);
  let i = 0;
  for (; i < argv.length && !isCommand(node); i++) {
    const word = itemAt(argv, i);
    if (word.startsWith("-")) {
      const words = leadingFlag(spelledLong(word), argv[i + 1]);
      rest.push(...words);
      i += words.length - 1;
      continue;
    }
    const readsAsHelp = aliasOpen && word === HELP_COMMAND;
    aliasOpen = false;
    if (readsAsHelp) {
      rest.push("--help=true");
      continue;
    }
    const next: Command | CommandTree | undefined = Object.hasOwn(node, word)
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
    const at = (name: string) => [...resolved.path, name].join(" ");
    const guess = suggest(unknown.name, unknown.available);
    throw frameworkError("UNKNOWN_COMMAND", `Unknown command "${cliName} ${at(unknown.name)}".`, {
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
    case "json": {
      const parsed = parseJson(raw);
      if (parsed.kind === "json") return parsed.value;
      if (kind === "json") return raw;
      throw frameworkError("INVALID_JSON", `${flag} expects a JSON object, got: ${raw}`, {
        cause: parsed.error,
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
  const parsed = jsonOrUndefined(raw);
  return Array.isArray(parsed) ? parsed : undefined;
};

/** The value `raw` gives `field`, added to what earlier words gave it. A flag's value splits on commas; a positional's does not (ADR 0008). */
function assigned(
  field: FieldSpec,
  raw: string,
  earlier: unknown,
  from: "flag" | "positional",
): unknown {
  if (field.kind !== "array") return coerce(field.kind, raw, field.flag);
  const list: readonly unknown[] = Array.isArray(earlier) ? earlier : [];
  const whole = parsedJsonArray(raw);
  if (whole) return [...list, ...whole];
  const items =
    from === "flag" && splitsOnCommas(field) ? raw.split(",").map((item) => item.trim()) : [raw];
  return [...list, ...items.map((item) => coerce(field.itemKind, item, field.flag))];
}

type Token =
  | { readonly type: "field"; readonly field: FieldSpec; readonly raw: string }
  | { readonly type: "flag"; readonly field: FieldSpec; readonly value: unknown }
  | { readonly type: "global"; readonly name: SwitchName; readonly on: boolean }
  | { readonly type: "option"; readonly name: OptionName; readonly raw: string }
  | { readonly type: "loose"; readonly raw: string }
  | { readonly type: "refused"; readonly refusal: Refusal }
  | { readonly type: "missingValue"; readonly name: string }
  | { readonly type: "short"; readonly raw: string }
  | { readonly type: "switchValue"; readonly flag: string; readonly raw: string }
  | { readonly type: "afterArray"; readonly field: FieldSpec; readonly raw: string }
  | { readonly type: "unknown"; readonly name: string };

// A negative number such as -3 stays a positional value.
const SHORT_FLAG = /^-[A-Za-z]/;

/** Classifies words without failing, so the parser and `switchedOn` read flags the same way. */
function tokenize(rest: readonly string[], grammar: Grammar): Token[] {
  const byKey = new Map(grammar.fields.map((field) => [field.key, field]));
  const tokens: Token[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = spelledLong(itemAt(rest, i));
    const previous = tokens.at(-1);
    if (word === "--") {
      tokens.push(...rest.slice(i + 1).map((raw): Token => ({ type: "loose", raw })));
      break;
    }
    if (SHORT_FLAG.test(word)) tokens.push({ type: "short", raw: word });
    else if (!word.startsWith("--")) {
      tokens.push(
        previous?.type === "field" && previous.field.kind === "array"
          ? { type: "afterArray", field: previous.field, raw: word }
          : { type: "loose", raw: word },
      );
    } else {
      const long = longFlag(word, rest[i + 1], byKey, grammar);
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
  byKey: ReadonlyMap<string, InputField>,
  { globals, refused }: Grammar,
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
  if (field && isSwitch(field)) {
    const value = inline === undefined ? true : coerce("boolean", inline, word);
    return switched({ type: "flag", field, value }, field.flag);
  }
  if (field) return valued((raw) => ({ type: "field", field, raw }));
  if (negated && isSwitch(negated)) {
    return switched({ type: "flag", field: negated, value: false }, negated.flag);
  }
  const refusal = refused.find((each) => each.flag === globalName);
  if (refusal) return done({ type: "refused", refusal });
  if (!isGlobalName(globalName) || !globals.includes(globalName)) {
    return done({ type: "unknown", name });
  }
  if (isOptionName(globalName)) {
    return valued((raw) => ({ type: "option", name: globalName, raw }));
  }
  return switched({ type: "global", name: globalName, on: inline !== "false" }, `--${name}`);
}

const validFlags = ({ fields, globals }: Grammar): string[] => [
  ...fields.map((field) => field.flag),
  ...globals.map((name) => `--${kebab(name)}`),
];

interface Synonym {
  readonly typed: readonly string[];
  /** Hinted only when the command takes this flag. */
  readonly flag: string;
  readonly more?: string;
}

const SYNONYMS: readonly Synonym[] = [
  { typed: ["--output", "--format", "-o"], flag: "--json", more: " Piped output is already JSON." },
  { typed: ["--yes", "--force", "-f"], flag: "--confirm" },
  { typed: ["--per-page", "--page-size", "--max", "--count", "-n"], flag: "--limit" },
];

const synonymOf = (typed: string): Synonym | undefined =>
  SYNONYMS.find((synonym) => synonym.typed.includes(typed));

/** Flags spelled like `typed`; none for a synonym, which names its meaning even when the command lacks that flag. */
function lookalikes(
  token: Extract<Token, { type: "short" | "unknown" }>,
  typed: string,
  valid: readonly string[],
  synonym: Synonym | undefined,
): string[] {
  if (token.type === "short") {
    const initial = `--${token.raw.slice(1, 2).toLowerCase()}`;
    return synonym ? [] : valid.filter((flag) => flag.startsWith(initial));
  }
  const close = suggest(typed, valid);
  return close && (!synonym || valid.includes(synonym.flag)) ? [close] : [];
}

function rejectFlag(
  token: Extract<Token, { type: "short" | "unknown" }>,
  grammar: Grammar,
  label: string,
): CliError {
  const valid = validFlags(grammar);
  const typed = token.type === "short" ? token.raw : `--${token.name}`;
  const synonym = synonymOf(typed);
  const taken = synonym && valid.includes(synonym.flag) ? synonym : undefined;
  const spelled = lookalikes(token, typed, valid, synonym);
  const guesses = [...spelled, ...(taken ? [taken.flag] : [])];
  const hint = guesses.length
    ? `Did you mean ${guesses.join(" or ")}?${spelled.length ? "" : (taken?.more ?? "")}`
    : `Valid flags: ${valid.join(", ")}.`;
  const short = token.type === "short";
  return frameworkError(
    "UNKNOWN_FLAG",
    short
      ? `Unknown flag ${typed} for "${label}"; only long flags are accepted.`
      : `Unknown flag ${typed} for "${label}".`,
    {
      hint: short ? `${hint} To pass a value that starts with a dash, put it after --.` : hint,
      details: { valid },
    },
  );
}

/** How an array flag takes several values, as help's flag row and the hint for a word after its value state it. */
export function severalValues(field: FieldSpec): string {
  const { flag } = field;
  const forms = splitsOnCommas(field)
    ? `repeat it (${flag} a ${flag} b), separate them with commas (${flag} a,b), or pass a JSON array for an item holding a comma (${flag} '["a,b"]')`
    : `repeat it (${flag} <json> ${flag} <json>), or pass one JSON array (${flag} '[<json>,<json>]')`;
  return `${forms}; put -- before a word that is a positional`;
}

function unexpected(raw: string, positionals: readonly string[], label: string): CliError {
  return frameworkError("UNEXPECTED_ARGUMENT", `Unexpected argument "${raw}" for "${label}".`, {
    hint: positionals.length
      ? `"${label}" takes ${positionals.length} positional argument(s): ${positionals.join(", ")}. Quote values containing spaces.`
      : `"${label}" takes no positional arguments; pass values as flags.`,
  });
}

/** What the parser read: the parsed words, or why it stopped with the global switches it had turned on by then. */
export type Read =
  | { readonly ok: true; readonly parsed: Parsed }
  | { readonly ok: false; readonly failure: unknown; readonly switches: ReadonlySet<SwitchName> };

/** The flags and positionals after the command path; `label` names the command in errors. */
export function read(grammar: Grammar, rest: readonly string[], label: string): Read {
  const switches = new Set<SwitchName>();
  try {
    const { positionals } = grammar;
    const byKey = new Map(grammar.fields.map((field) => [field.key, field]));
    const values: Record<string, unknown> = {};
    const options: Partial<Record<OptionName, string>> = {};
    const loose: string[] = [];

    for (const token of tokenize(rest, grammar)) {
      switch (token.type) {
        case "loose":
          loose.push(token.raw);
          break;
        case "flag":
          values[token.field.key] = token.value;
          break;
        case "field":
          values[token.field.key] = assigned(
            token.field,
            token.raw,
            values[token.field.key],
            "flag",
          );
          break;
        case "global":
          if (token.on) switches.add(token.name);
          else switches.delete(token.name);
          break;
        case "option":
          options[token.name] = token.raw;
          break;
        case "missingValue":
          throw frameworkError("MISSING_VALUE", `--${token.name} expects a value.`);
        case "switchValue":
          throw frameworkError(
            "UNEXPECTED_ARGUMENT",
            `Unexpected argument "${token.raw}" for "${label}".`,
            { hint: `${token.flag} takes no value: write ${token.flag}, or ${token.flag}=false.` },
          );
        case "afterArray":
          throw frameworkError(
            "UNEXPECTED_ARGUMENT",
            `Unexpected argument "${token.raw}" for "${label}".`,
            { hint: `${token.field.flag} takes several values: ${severalValues(token.field)}.` },
          );
        case "refused":
          throw frameworkError(token.refusal.code, `"${label}" ${token.refusal.reason}.`, {
            hint: token.refusal.hint,
          });
        case "short":
        case "unknown":
          throw rejectFlag(token, grammar, label);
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

    return { ok: true, parsed: { values, switches, options } };
  } catch (failure) {
    return { ok: false, failure, switches: new Set(switches) };
  }
}

/** Whether the words turn on the global switch `name`, read without failing, so a call that fails to parse still tells. */
export function switchedOn(
  tree: CommandTree,
  argv: readonly string[],
  grammarOf: (path: readonly string[]) => Grammar | undefined,
  name: SwitchName,
): boolean {
  const { path, node, rest } = walk(tree, argv);
  const grammar = (isCommand(node) ? grammarOf(path) : undefined) ?? GROUP_GRAMMAR;
  let on = false;
  for (const token of tokenize(rest, grammar)) {
    if (token.type === "global" && token.name === name) on = token.on;
  }
  return on;
}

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
  fields: readonly InputField[],
): string[] {
  return fields.flatMap((field) => {
    const value = input[field.key];
    if (value === undefined) return [];
    if (isSwitch(field)) return [value ? field.flag : negated(field)];
    return spell(field, value).flatMap((item) => [field.flag, item]);
  });
}

function renderFields(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  fields: readonly InputField[],
): string[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const leading = renderPositionals(input, command.positionals, byKey);
  const rest = fields.filter((field) => !leading.placed.has(field.key));
  return [...leading.words, ...renderFlags(input, rest)];
}

/** The flags and positionals that parse back to `input`, each field it holds and none it lacks. Never `--confirm`, so no rendered call is ready to delete. */
const render = (command: Compiled, input: Readonly<Record<string, unknown>>): string[] =>
  renderFields(
    command,
    input,
    command.fields.filter((field) => !isConfirm(field)),
  );

/** Every field `input` holds, `--confirm` included: what a dry run hands back, and what the round trip checks. */
const renderConfirmed = (command: Compiled, input: Readonly<Record<string, unknown>>): string[] =>
  renderFields(command, input, command.fields);

const negated = (field: FieldSpec): string => `--no-${field.flag.slice(2)}`;

/** The flag as a caller writes it: a boolean that only takes false is written negated. */
export const spelledFlag = (field: FieldSpec): string =>
  field.kind === "boolean" && field.constant === false ? negated(field) : field.flag;

/** How a command is called, as help's first line shows it: `todo add <title> [flags]`. */
export function usage(cliName: string, command: Compiled): string {
  const byKey = new Map(command.fields.map((field) => [field.key, field]));
  const args = command.positionals.map((key) => {
    const field = byKey.get(key);
    const name = field?.kind === "array" ? `${key}...` : key;
    return field?.required ? `<${name}>` : `[${name}]`;
  });
  return [cliName, ...command.path, ...args, "[flags]"].join(" ");
}

/** The words after the CLI name that call `command` with `input`. */
const argvOf = (command: Compiled, input: Readonly<Record<string, unknown>>): string[] => [
  ...command.path,
  ...render(command, input),
];

const shellQuote = (word: string): string =>
  /^[\w@%+:,./-][\w@%+=:,./-]*$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;

/** What a handed-back call keeps of the call it continues: the CLI's name and the global flags, so it reads like that call. */
export interface Carried {
  readonly cliName: string;
  /** The `--fields` paths, joined by commas. */
  readonly fields: string | undefined;
  /** Whether the call asked for `--json` itself. */
  readonly json: boolean;
}

const carriedWords = (carried: Carried): string[] => [
  ...(carried.fields === undefined ? [] : ["--fields", carried.fields]),
  ...(carried.json ? ["--json"] : []),
];

const shellLine = (words: readonly string[]): string => words.map(shellQuote).join(" ");

/** The call as help or a hint offers it: a destructive one as its dry run, so none is ready to delete. */
const offeredLine = (cliName: string, command: Compiled, argv: readonly string[]): string =>
  shellLine([cliName, ...argv, ...(command.effect === "destructive" ? ["--dry-run"] : [])]);

/** An example's call: as `--schema` lists it, as help offers it, and as the words after the CLI name. */
export interface ExampleCall {
  readonly line: string;
  readonly offered: string;
  readonly argv: readonly string[];
}

/** An example's call, which cannot fail: `createCli` checked every example survives its Command Line. */
export const exampleCall = (
  cliName: string,
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
): ExampleCall => {
  const argv = argvOf(command, input);
  return {
    line: shellLine([cliName, ...argv]),
    offered: offeredLine(cliName, command, argv),
    argv,
  };
};

// A shell argument is a C string of bytes: NUL ends it, and a lone surrogate has no UTF-8 encoding.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** What in `word` no shell argument carries byte for byte, if anything. */
function uncarried(word: string): string | undefined {
  if (word.includes("\u0000")) return "a NUL character";
  if (LONE_SURROGATE.test(word)) return "a lone surrogate";
  return undefined;
}

/** Why a rendered word of `input` cannot be a shell argument, naming the field it renders. */
function shellIssue(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
): string | undefined {
  for (const field of command.fields) {
    if (input[field.key] === undefined) continue;
    const words = renderConfirmed(command, { [field.key]: input[field.key] });
    const what = words.map(uncarried).find((found) => found !== undefined);
    if (what) return `${field.flag} holds ${what}, which a shell argument cannot carry`;
  }
  return undefined;
}

/** A field's value through the field's own schema, so a coercion or transform reads the same on both sides. */
const fieldValue = (
  command: Compiled,
  key: string,
  value: unknown,
): { readonly ok: true; readonly data: unknown } | { readonly ok: false } => {
  const result = fieldSchema(command.input, key)?.safeParse(value);
  return result?.success ? { ok: true, data: result.data } : { ok: false };
};

const firstIssue = (error: z.ZodError): string => {
  const first = error.issues[0];
  return `${first?.path.join(".")}: ${first?.message}`;
};

// JSON.stringify throws a TypeError on a cyclic value or a BigInt.
function renderIssue(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
): string | undefined {
  try {
    renderConfirmed(command, input);
    return undefined;
  } catch (error) {
    if (error instanceof TypeError) return `cannot be rendered: ${error.message}`;
    throw error;
  }
}

/** Why `input` does not come back from its own Command Line, or undefined when it does. Only the fields `input` holds are compared, so a default computed per call never differs. */
function roundTrip(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  const unrenderable = renderIssue(command, input);
  if (unrenderable) return unrenderable;
  const uncarriable = shellIssue(command, input);
  if (uncarriable) return uncarriable;
  const words = read(command, renderConfirmed(command, input), label);
  if (!words.ok) {
    if (words.failure instanceof CliError) return words.failure.message;
    throw words.failure;
  }
  const { values } = words.parsed;
  const result = command.input.safeParse(values);
  if (!result.success) return firstIssue(result.error);
  const changed = command.fields.find(
    (field) =>
      Object.hasOwn(input, field.key) &&
      !isDeepStrictEqual(
        fieldValue(command, field.key, values[field.key]),
        fieldValue(command, field.key, input[field.key]),
      ),
  );
  return changed ? `${changed.flag} parses back as ${inspect(values[changed.key])}` : undefined;
}

/** Why `input` cannot be handed to a caller as a Command Line of `command`, or undefined when it can. */
export function commandLineIssue(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  label: string,
): string | undefined {
  const result = command.input.safeParse(input);
  if (!result.success) return `fails the input schema: ${firstIssue(result.error)}`;
  const broken = roundTrip(command, input, label);
  return broken ? `does not survive its command line: ${broken}` : undefined;
}

/** Why a Command Line is handed back. The author's code made the input of `next`, `resume` and `commandLine`; the caller gave that of `dryRun`, `wait` and `again`. */
export type Purpose =
  | { readonly kind: "next" }
  | { readonly kind: "resume"; readonly by: string }
  | { readonly kind: "commandLine" }
  | { readonly kind: "dryRun" }
  | { readonly kind: "wait" }
  | { readonly kind: "again" };

export type HandedBack = { readonly line: string } | { readonly failure: CliError };

const authorBug = (message: string): CliError =>
  frameworkError("OUTPUT_INVALID", message, { hint: BUG_HINT });

function failureOf(purpose: Purpose, label: string, issue: string): CliError {
  switch (purpose.kind) {
    case "next":
      return authorBug(`"${label}" returned a next page whose call ${issue}`);
    case "resume":
      return authorBug(
        `"${purpose.by}" started a job, but the status call it resumes with ${issue}`,
      );
    case "commandLine":
      return authorBug(`ctx.commandLine's input for "${label}" ${issue}`);
    case "dryRun":
      return frameworkError(
        "INVALID_INPUT",
        `A dry run hands back its call as a Command Line, but this one ${issue}.`,
      );
    case "wait":
      return frameworkError(
        "INVALID_INPUT",
        `A read job hands back its call as a Command Line when its wait ends, but this one ${issue}.`,
      );
    case "again":
      return frameworkError(
        "INVALID_INPUT",
        `"${label}" is still waiting; repeat it with the same input through --input, since its call ${issue}.`,
      );
  }
}

function lineFor(
  purpose: Purpose,
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  carried: Carried,
): string {
  switch (purpose.kind) {
    case "commandLine":
      return offeredLine(carried.cliName, command, argvOf(command, input));
    case "dryRun":
      return shellLine([carried.cliName, ...command.path, ...renderConfirmed(command, input)]);
    default:
      return shellLine([carried.cliName, ...argvOf(command, input), ...carriedWords(carried)]);
  }
}

/** A dry run's call repeats a destructive command's Target in `--confirm`. */
function handedInput(
  purpose: Purpose,
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const target = purpose.kind === "dryRun" ? command.confirm?.target : undefined;
  return target ? { ...input, [CONFIRM]: input[target.key] } : input;
}

/** The Command Line that calls `command` with `input`, checked to parse back to it, or the failure `purpose` makes of an input that does not. */
export function handBack(
  command: Compiled,
  input: Readonly<Record<string, unknown>>,
  purpose: Purpose,
  carried: Carried,
): HandedBack {
  const label = [carried.cliName, ...command.path].join(" ");
  const handed = handedInput(purpose, command, input);
  const issue = commandLineIssue(command, handed, label);
  return issue
    ? { failure: failureOf(purpose, label, issue) }
    : { line: lineFor(purpose, command, handed, carried) };
}

function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`No item at index ${index} of ${items.length}.`);
  return item;
}

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(
        Math.min(
          itemAt(previous, j) + 1,
          itemAt(row, j - 1) + 1,
          itemAt(previous, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    previous = row;
  }
  return itemAt(previous, b.length);
}

const MIN_TYPO_DISTANCE = 2;
const TYPO_LENGTH_RATIO = 3;

/** The closest candidate within a small edit distance, for "did you mean" hints. */
function suggest(typed: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(MIN_TYPO_DISTANCE, Math.floor(typed.length / TYPO_LENGTH_RATIO)) + 1;
  for (const candidate of candidates) {
    const d = distance(typed, candidate);
    if (d < bestDistance) [best, bestDistance] = [candidate, d];
  }
  return best;
}
