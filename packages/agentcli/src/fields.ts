import { frameworkError } from "./errors.ts";
import { printable } from "./output.ts";
import { dereferenced, isSchema, type JsonSchema, type RefScope, refScope } from "./schema.ts";

/** The paths `--fields` can name in a result: an open part, such as a record or a loose object, takes any path below it. */
export type Selectable =
  | { readonly open: true }
  | { readonly open: false; readonly fields: Readonly<Record<string, Selectable>> };

export const ANY_FIELD: Selectable = { open: true };
const NO_FIELDS: Selectable = { open: false, fields: {} };
const SCALAR_TYPES: readonly unknown[] = ["string", "number", "integer", "boolean", "null"];

const variantsOf = (schema: JsonSchema): JsonSchema[] | undefined => {
  const variants = schema.anyOf ?? schema.oneOf ?? schema.allOf;
  return Array.isArray(variants) ? variants.filter(isSchema) : undefined;
};

/** A path is selectable when either side takes it. */
function merged(a: Selectable, b: Selectable): Selectable {
  if (a.open || b.open) return ANY_FIELD;
  const fields: Record<string, Selectable> = { ...a.fields };
  for (const [key, value] of Object.entries(b.fields)) {
    const earlier = fields[key];
    fields[key] = earlier ? merged(earlier, value) : value;
  }
  return { open: false, fields };
}

const anyOf = (schemas: readonly JsonSchema[], scope: RefScope): Selectable =>
  schemas.map((schema) => selectableAt(schema, scope)).reduce(merged, NO_FIELDS);

/** What `--fields` can select from data that fits `schema`, read from its output JSON Schema. */
export const selectableOf = (schema: JsonSchema): Selectable =>
  selectableAt(schema, refScope(schema, "Reading the paths --fields can select"));

function selectableAt(node: JsonSchema, outer: RefScope): Selectable {
  const at = dereferenced(node, outer);
  if (at.kind === "cycle") return ANY_FIELD;
  const { schema, scope } = at;
  if (schema.type === "array") {
    const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems.filter(isSchema) : [];
    const items = isSchema(schema.items) ? [schema.items] : [];
    return prefix.length || items.length ? anyOf([...prefix, ...items], scope) : ANY_FIELD;
  }
  const variants = variantsOf(schema);
  if (variants) {
    const nonNull = variants.filter((variant) => variant.type !== "null");
    return anyOf(nonNull, scope);
  }
  if (isSchema(schema.properties)) {
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
      return ANY_FIELD;
    }
    return {
      open: false,
      fields: Object.fromEntries(
        Object.entries(schema.properties).map(([key, value]) => [
          key,
          selectableAt(isSchema(value) ? value : {}, scope),
        ]),
      ),
    };
  }
  if (SCALAR_TYPES.includes(schema.type) || schema.enum !== undefined || "const" in schema) {
    return NO_FIELDS;
  }
  return ANY_FIELD;
}

/** The dot-paths of a `--fields` value. */
export const pathsOf = (value: string): string[] => value.split(",").map((path) => path.trim());

/** Rejects a path the output schema rules out, before the command runs. */
export function checkPaths(selectable: Selectable, paths: readonly string[], label: string): void {
  for (const path of paths) checkPath(selectable, path, label);
}

function checkPath(selectable: Selectable, path: string, label: string): void {
  const segments = path.split(".");
  let at = selectable;
  for (const [index, segment] of segments.entries()) {
    if (at.open) return;
    const next = Object.hasOwn(at.fields, segment) ? at.fields[segment] : undefined;
    if (next === undefined) {
      const parent = segments.slice(0, index);
      const valid = Object.keys(at.fields).map((key) => [...parent, key].join("."));
      throw frameworkError(
        "UNKNOWN_FIELD",
        `--fields path "${path}" is not in the output of "${label}".`,
        {
          hint: valid.length
            ? `Valid paths here: ${valid.join(", ")}.`
            : `"${parent.join(".")}" has no fields below it.`,
          details: { valid },
        },
      );
    }
    at = next;
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

function pick(value: unknown, paths: readonly (readonly string[])[]): unknown {
  const data = printable(value);
  if (Array.isArray(data)) return data.map((item) => pick(item, paths));
  if (!isRecord(data)) return data;
  const heads = new Set(paths.flatMap((path) => path.slice(0, 1)));
  return Object.fromEntries(
    [...heads]
      .filter((head) => Object.hasOwn(data, head))
      .map((head) => {
        const deeper = paths.filter((path) => path[0] === head).map((path) => path.slice(1));
        const value = data[head];
        return [head, deeper.some((path) => path.length === 0) ? value : pick(value, deeper)];
      }),
  );
}

/** Keeps only the given dot-paths; arrays are projected item by item at any depth. */
export const project = (data: unknown, paths: readonly string[]): unknown =>
  pick(
    data,
    paths.map((path) => path.split(".")),
  );
