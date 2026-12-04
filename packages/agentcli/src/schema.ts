import { z } from "zod";

import { BUG_HINT, frameworkError } from "./errors.ts";
import { isRecord } from "./internal/guards.ts";
import { tokenKey } from "./internal/json-pointer.ts";
import { isNumberKind } from "./number-word.ts";

export type Kind =
  | "string"
  | "integer"
  | "number"
  | "boolean"
  | "array"
  | "record"
  | "object"
  | "json";

export interface FieldSpec {
  readonly key: string;
  readonly flag: string;
  readonly kind: Kind;
  readonly itemKind: Kind;
  readonly required: boolean;
  readonly description: string | undefined;
  readonly default: unknown;
  /** The values a string field takes, when it takes only those. */
  readonly enum: readonly string[] | undefined;
  /** The one value the field takes, when it takes only one. */
  readonly constant: unknown;
  readonly nullable: boolean;
}

export type JsonSchema = Readonly<Record<string, unknown>>;

export const isSchema: (value: unknown) => value is JsonSchema = isRecord;

const schemasIn = (value: unknown): JsonSchema[] =>
  Array.isArray(value) ? value.filter(isSchema) : [];

export function toJsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: "any" });
  return rest;
}

/** Where a reader of a converted schema stands: the schema whose `$defs` its `$ref`s name, and the `$ref`s it followed to get here. */
export interface RefScope {
  readonly root: JsonSchema;
  readonly reader: string;
  readonly path: ReadonlySet<string>;
}

export const refScope = (root: JsonSchema, reader: string): RefScope => ({
  root,
  reader,
  path: new Set(),
});

const DEFS_POINTER = "#/$defs/";

function definitionNamed(ref: string, root: JsonSchema): JsonSchema | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith(DEFS_POINTER) || !isSchema(root.$defs)) return undefined;
  const segment = ref.slice(DEFS_POINTER.length);
  if (segment.includes("/")) return undefined;
  const name = tokenKey(segment);
  const definition = Object.hasOwn(root.$defs, name) ? root.$defs[name] : undefined;
  return isSchema(definition) ? definition : undefined;
}

export type Dereferenced =
  | { readonly kind: "schema"; readonly schema: JsonSchema; readonly scope: RefScope }
  | { readonly kind: "cycle" };

/**
 * `node` with its chain of local `$ref`s followed, each target merged with the keywords beside its `$ref`, which win, and the scope to read inside it.
 * Throws for a `$ref` other than `#` or `#/$defs/<name>` naming a definition in `scope.root`.
 */
export function dereferenced(node: JsonSchema, scope: RefScope): Dereferenced {
  const { $ref: ref, ...siblings } = node;
  if (typeof ref !== "string") return { kind: "schema", schema: node, scope };
  if (scope.path.has(ref)) return { kind: "cycle" };
  const target = definitionNamed(ref, scope.root);
  if (!target) {
    throw frameworkError(
      "INTERNAL",
      `${scope.reader}: the $ref "${ref}" does not resolve; only "#" and "#/$defs/<name>" naming a definition in the same schema do.`,
      { hint: BUG_HINT, details: { $ref: ref, reader: scope.reader } },
    );
  }
  return dereferenced(
    { ...target, ...siblings },
    { ...scope, path: new Set([...scope.path, ref]) },
  );
}

const SCALAR_KINDS: ReadonlySet<Kind> = new Set(["string", "integer", "number", "boolean"]);

function unionKind(kinds: readonly Kind[]): Kind {
  const [first, ...rest] = kinds;
  if (first !== undefined && SCALAR_KINDS.has(first) && rest.every((kind) => kind === first)) {
    return first;
  }
  return kinds.every(isNumberKind) ? "number" : "json";
}

type Deref = (node: JsonSchema) => JsonSchema;

/** The variants besides null, of an `anyOf` or of a `type` list such as `["string", "null"]`. */
function nonNullVariants(schema: JsonSchema, deref: Deref): JsonSchema[] | undefined {
  if (Array.isArray(schema.anyOf)) {
    return schemasIn(schema.anyOf)
      .map(deref)
      .filter((variant) => variant.type !== "null");
  }
  if (!Array.isArray(schema.type)) return undefined;
  const types: readonly unknown[] = schema.type;
  return types.filter((type) => type !== "null").map((type) => ({ ...schema, type }));
}

function recordValues(schema: JsonSchema, deref: Deref): JsonSchema | undefined {
  if (schema.type !== "object" || schema.properties !== undefined) return undefined;
  return isSchema(schema.additionalProperties) ? deref(schema.additionalProperties) : undefined;
}

function kindOf(schema: JsonSchema | undefined, deref: Deref): Kind {
  if (!schema) return "json";
  const variants = nonNullVariants(schema, deref);
  if (variants?.length === 1) return kindOf(variants[0], deref);
  if (variants?.length) return unionKind(variants.map((variant) => kindOf(variant, deref)));
  switch (schema.type) {
    case "string":
    case "boolean":
    case "array":
    case "object":
      return schema.type;
    case "integer":
    case "number":
      return schema.type;
    default:
      return Array.isArray(schema.enum) && schema.enum.every((v) => typeof v === "string")
        ? "string"
        : "json";
  }
}

const stringsIn = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;

function unwrapNullable(schema: JsonSchema, deref: Deref): JsonSchema {
  const variants = nonNullVariants(schema, deref);
  return variants?.length === 1 ? { ...schema, ...variants[0] } : schema;
}

export const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function fieldsFrom(input: z.ZodObject): FieldSpec[] {
  const root = toJsonSchema(input, "input");
  const scope = refScope(root, "Reading the flags or variables of a command");
  const deref: Deref = (node) => {
    const at = dereferenced(node, scope);
    return at.kind === "schema" ? at.schema : {};
  };
  const schema = deref(root);
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const properties = isSchema(schema.properties) ? schema.properties : {};
  return Object.entries(properties).map(([key, value]) => {
    const raw = deref(isSchema(value) ? value : {});
    const prop = unwrapNullable(raw, deref);
    const values = recordValues(prop, deref);
    const items = isSchema(prop.items) ? deref(prop.items) : values;
    const kind = kindOf(prop, deref);
    return {
      key,
      flag: `--${kebab(key)}`,
      kind:
        kind === "object" && values && SCALAR_KINDS.has(kindOf(values, deref)) ? "record" : kind,
      itemKind: kindOf(items, deref),
      required: required.has(key),
      description: typeof raw.description === "string" ? raw.description : undefined,
      default: raw.default,
      enum: stringsIn((items ?? prop).enum),
      constant: prop.const,
      nullable: [raw, ...schemasIn(raw.anyOf).map(deref)].some(
        (variant) =>
          variant.type === "null" || (Array.isArray(variant.type) && variant.type.includes("null")),
      ),
    };
  });
}
