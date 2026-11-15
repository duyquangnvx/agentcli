import { UsageError } from "./errors.js";
import type { JsonSchema } from "./schema.js";

// A scalar is closed with no properties; an open shape (a record, a loose object, a $ref, unknown) cannot be checked below.
type Shape =
  | { open: true }
  | { open: false; properties: Record<string, JsonSchema> };

const OPEN: Shape = { open: true };
const SCALARS = new Set(["string", "number", "integer", "boolean", "null"]);

function shapeOf(schema: JsonSchema): Shape {
  if (schema.type === "array") return shapeOf(schema.items ?? {});
  const variants: JsonSchema[] | undefined =
    schema.anyOf ?? schema.oneOf ?? schema.allOf;
  if (variants) {
    const shapes = variants.filter((v) => v.type !== "null").map(shapeOf);
    if (shapes.some((s) => s.open)) return OPEN;
    return {
      open: false,
      properties: Object.assign(
        {},
        ...shapes.map((s) => (s.open ? {} : s.properties)),
      ),
    };
  }
  if (schema.properties)
    return schema.additionalProperties
      ? OPEN
      : { open: false, properties: schema.properties };
  if (SCALARS.has(schema.type) || schema.enum || schema.const !== undefined)
    return { open: false, properties: {} };
  return OPEN;
}

/** Rejects `--fields` paths the output schema rules out, before the command runs. */
export function checkFields(
  output: JsonSchema,
  fields: readonly string[],
  label: string,
): void {
  for (const field of fields) {
    const segments = field.split(".");
    let at = output;
    for (const [index, segment] of segments.entries()) {
      const shape = shapeOf(at);
      if (shape.open) break;
      if (!Object.hasOwn(shape.properties, segment)) {
        const parent = segments.slice(0, index);
        const valid = Object.keys(shape.properties).map((key) =>
          [...parent, key].join("."),
        );
        throw new UsageError(
          "UNKNOWN_FIELD",
          `--fields path "${field}" is not in the output of "${label}".`,
          {
            hint: valid.length
              ? `Valid paths here: ${valid.join(", ")}.`
              : `"${parent.join(".")}" has no fields below it.`,
            details: { valid },
          },
        );
      }
      at = shape.properties[segment]!;
    }
  }
}
