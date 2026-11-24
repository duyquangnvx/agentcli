import { z } from "zod";

export type Kind = "string" | "number" | "boolean" | "array" | "object" | "json";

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

export const isSchema = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const schemasIn = (value: unknown): JsonSchema[] =>
  Array.isArray(value) ? value.filter(isSchema) : [];

export function toJsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: "any" });
  return rest;
}

const SCALAR_KINDS: ReadonlySet<Kind> = new Set(["string", "number", "boolean"]);

const sameScalarKind = ([first, ...rest]: Kind[]): Kind =>
  first !== undefined && SCALAR_KINDS.has(first) && rest.every((kind) => kind === first)
    ? first
    : "json";

/** The variants besides null, of an `anyOf` or of a `type` list such as `["string", "null"]`. */
function nonNullVariants(schema: JsonSchema): JsonSchema[] | undefined {
  if (Array.isArray(schema.anyOf)) {
    return schemasIn(schema.anyOf).filter((variant) => variant.type !== "null");
  }
  if (!Array.isArray(schema.type)) return undefined;
  const types: readonly unknown[] = schema.type;
  return types.filter((type) => type !== "null").map((type) => ({ ...schema, type }));
}

function kindOf(schema: JsonSchema | undefined): Kind {
  if (!schema) return "json";
  const variants = nonNullVariants(schema);
  if (variants?.length === 1) return kindOf(variants[0]);
  if (variants?.length) return sameScalarKind(variants.map(kindOf));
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
      return Array.isArray(schema.enum) && schema.enum.every((v) => typeof v === "string")
        ? "string"
        : "json";
  }
}

const stringsIn = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;

function unwrapNullable(schema: JsonSchema): JsonSchema {
  const variants = nonNullVariants(schema);
  return variants?.length === 1 ? { ...schema, ...variants[0] } : schema;
}

export const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function fieldsFrom(input: z.ZodObject): FieldSpec[] {
  const schema = toJsonSchema(input, "input");
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const properties = isSchema(schema.properties) ? schema.properties : {};
  return Object.entries(properties).map(([key, value]) => {
    const raw = isSchema(value) ? value : {};
    const prop = unwrapNullable(raw);
    return {
      key,
      flag: `--${kebab(key)}`,
      kind: kindOf(prop),
      itemKind: kindOf(isSchema(prop.items) ? prop.items : undefined),
      required: required.has(key),
      description: typeof raw.description === "string" ? raw.description : undefined,
      default: raw.default,
      enum: stringsIn((isSchema(prop.items) ? prop.items : prop).enum),
      constant: prop.const,
      nullable: [raw, ...schemasIn(raw.anyOf)].some(
        (variant) =>
          variant.type === "null" || (Array.isArray(variant.type) && variant.type.includes("null")),
      ),
    };
  });
}
