import { frameworkError } from "./errors.ts";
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

/** A field's value after one more word: an array appends, splitting on commas unless its items are objects or JSON, where a comma is JSON syntax. */
export function assigned(field: FieldSpec, raw: string, earlier: unknown): unknown {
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

const text = (kind: Kind, value: unknown): string =>
  typeof value === "string" && kind !== "json" ? value : JSON.stringify(value);

/**
 * The words that parse back to `value`. A string of a json field is quoted, since parsing reads JSON when it can.
 * An array is one JSON word when parsing would spread, split or trim an item, or when it is empty and would leave no word.
 */
export function spell(field: FieldSpec, value: unknown): string[] {
  if (field.kind !== "array" || !Array.isArray(value)) return [text(field.kind, value)];
  const items = value.map((item) => text(field.itemKind, item));
  const survivesSplit = (item: string) =>
    !splitsOnCommas(field) || (!item.includes(",") && item === item.trim());
  const whole =
    items.length === 0 ||
    items.some((item) => item.trimStart().startsWith("[") || !survivesSplit(item));
  return whole ? [JSON.stringify(value)] : items;
}
