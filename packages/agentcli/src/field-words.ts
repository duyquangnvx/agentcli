import { type CliError, frameworkError } from "./errors.ts";
import { jsonOrUndefined, parseJson } from "./internal/json.ts";
import { numberOf } from "./number-word.ts";
import type { FieldSpec, Kind } from "./schema.ts";

export function booleanOf(raw: string): boolean | string {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
}

function coerce(kind: Kind, raw: string, flag: string): unknown {
  switch (kind) {
    case "integer":
    case "number":
      return numberOf(kind, raw);
    case "boolean":
      return booleanOf(raw);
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

const splitsOnCommas = (field: FieldSpec): boolean =>
  field.itemKind !== "object" && field.itemKind !== "json";

const parsedJsonArray = (raw: string): unknown[] | undefined => {
  if (!raw.trimStart().startsWith("[")) return undefined;
  const parsed = jsonOrUndefined(raw);
  return Array.isArray(parsed) ? parsed : undefined;
};

/** The failure of a flag given twice, or of a record flag's key given twice when `key` is set. */
export function repeated(flag: string, label: string, hint: string, key?: string): CliError {
  const what = key === undefined ? flag : `${flag} key ${JSON.stringify(key)}`;
  return frameworkError("REPEATED_FLAG", `${what} is given more than once for "${label}".`, {
    hint,
    details: key === undefined ? { flag } : { flag, key },
  });
}

const isMap = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function pairsOf(field: FieldSpec, raw: string): Readonly<Record<string, unknown>> {
  const { flag } = field;
  if (raw.startsWith("{")) {
    const parsed = parseJson(raw);
    if (parsed.kind === "json" && isMap(parsed.value)) return parsed.value;
    throw frameworkError("INVALID_JSON", `${flag} expects a JSON object, got: ${raw}`, {
      cause: parsed.kind === "not-json" ? parsed.error : undefined,
    });
  }
  const eq = raw.indexOf("=");
  if (eq === -1) {
    const message = `expects key=value, got ${JSON.stringify(raw)}`;
    throw frameworkError("INVALID_INPUT", `Invalid input: ${flag}: ${message}.`, {
      hint: `Write ${flag} key=value, once per key, or pass a JSON object (${flag} '{"key":"value"}').`,
      details: { issues: [{ flag, path: field.key, message }] },
    });
  }
  return Object.fromEntries([[raw.slice(0, eq), coerce(field.itemKind, raw.slice(eq + 1), flag)]]);
}

function withPairs(
  field: FieldSpec,
  raw: string,
  earlier: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  const map = isMap(earlier) ? earlier : {};
  const pairs = pairsOf(field, raw);
  const again = Object.keys(pairs).find((key) => Object.hasOwn(map, key));
  if (again !== undefined) {
    throw repeated(field.flag, label, `Give each key of ${field.flag} once.`, again);
  }
  return Object.fromEntries([...Object.entries(map), ...Object.entries(pairs)]);
}

/**
 * A field's value after one more word. An array appends, splitting on commas unless its items are objects or JSON, where a comma is JSON syntax.
 * A record adds a `key=value` pair or a JSON object's pairs, and fails `REPEATED_FLAG` on a key it holds.
 */
export function assigned(field: FieldSpec, raw: string, earlier: unknown, label: string): unknown {
  if (field.kind === "record") return withPairs(field, raw, earlier, label);
  if (field.kind !== "array") return coerce(field.kind, raw, field.flag);
  const list: readonly unknown[] = Array.isArray(earlier) ? earlier : [];
  const whole = parsedJsonArray(raw);
  if (whole) return [...list, ...whole];
  const items = splitsOnCommas(field) ? raw.split(",").map((item) => item.trim()) : [raw];
  return [...list, ...items.map((item) => coerce(field.itemKind, item, field.flag))];
}

/** How an array flag takes several values, as help's flag row and the hint for a word after its value state it. */
export function severalValues(field: FieldSpec): string {
  const { flag } = field;
  const forms = splitsOnCommas(field)
    ? `repeat it (${flag} a ${flag} b), separate them with commas (${flag} a,b), or pass a JSON array for an item holding a comma (${flag} '["a,b"]')`
    : `repeat it (${flag} <json> ${flag} <json>), or pass one JSON array (${flag} '[<json>,<json>]')`;
  return `${forms}; put -- before a word that is a positional`;
}

/** How a record flag takes several pairs, as help's flag row states it. */
export const severalPairs = ({ flag }: FieldSpec): string =>
  `repeat it (${flag} a=1 ${flag} b=2) or pass a JSON object; each value is taken whole, commas included`;

const text = (kind: Kind, value: unknown): string =>
  typeof value === "string" && kind !== "json" ? value : JSON.stringify(value);

const splitsAsPair = (key: string): boolean => !key.includes("=") && !key.startsWith("{");

function spellPairs(field: FieldSpec, map: Readonly<Record<string, unknown>>): string[] {
  const entries = Object.entries(map);
  if (entries.length === 0 || !entries.every(([key]) => splitsAsPair(key))) {
    return [JSON.stringify(map)];
  }
  return entries.map(([key, item]) => `${key}=${text(field.itemKind, item)}`);
}

/**
 * The words that parse back to `value`. A string of a json field is quoted, since parsing reads JSON when it can.
 * An array is one JSON word when parsing would spread, split or trim an item, or when it is empty and would leave no word.
 * A record is one JSON word when a key would not split back from its pair, or when it is empty.
 */
export function spell(field: FieldSpec, value: unknown): string[] {
  if (field.kind === "record" && isMap(value)) return spellPairs(field, value);
  if (field.kind !== "array" || !Array.isArray(value)) return [text(field.kind, value)];
  const items = value.map((item) => text(field.itemKind, item));
  const survivesSplit = (item: string) =>
    !splitsOnCommas(field) || (!item.includes(",") && item === item.trim());
  const whole =
    items.length === 0 ||
    items.some((item) => item.trimStart().startsWith("[") || !survivesSplit(item));
  return whole ? [JSON.stringify(value)] : items;
}
