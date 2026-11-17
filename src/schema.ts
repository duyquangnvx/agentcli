import { z } from "zod";

export type Kind = "string" | "number" | "boolean" | "array" | "object" | "json";

export interface FieldSpec {
  readonly key: string;
  readonly flag: string;
  readonly kind: Kind;
  readonly itemKind: Kind;
  readonly required: boolean;
  readonly description?: string;
  readonly default?: unknown;
  readonly enum?: readonly unknown[];
}

// biome-ignore lint/suspicious/noExplicitAny: JSON Schema documents are walked by key without narrowing each level.
export type JsonSchema = Readonly<Record<string, any>>;

export function toJsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
  }) as JsonSchema;
  return rest;
}

function kindOf(schema: JsonSchema | undefined): Kind {
  if (!schema) return "json";
  const variants = (schema.anyOf as JsonSchema[] | undefined)?.filter((v) => v.type !== "null");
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
      return schema.enum?.every((v: unknown) => typeof v === "string") ? "string" : "json";
  }
}

const SCALAR_KINDS: ReadonlySet<Kind> = new Set(["string", "number", "boolean"]);

const sameScalarKind = ([first, ...rest]: Kind[]): Kind =>
  first !== undefined && SCALAR_KINDS.has(first) && rest.every((kind) => kind === first)
    ? first
    : "json";

function unwrapNullable(schema: JsonSchema): JsonSchema {
  const variants = (schema.anyOf as JsonSchema[] | undefined)?.filter((v) => v.type !== "null");
  return variants?.length === 1 ? { ...schema, ...variants[0] } : schema;
}

export function fieldsFrom(input: z.ZodObject): FieldSpec[] {
  const schema = toJsonSchema(input, "input");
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

export const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
