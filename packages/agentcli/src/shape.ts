import type { z } from "zod";

/** The schema of `key` in an object schema, or undefined when it has no such field. */
export const fieldSchema = (object: z.ZodObject, key: string): z.ZodType | undefined => {
  const shape: Readonly<Partial<Record<string, z.ZodType>>> = object.shape;
  return Object.hasOwn(shape, key) ? shape[key] : undefined;
};

/** Each field of an object schema with its schema, in declaration order. */
export const fieldEntries = (object: z.ZodObject): [string, z.ZodType][] => {
  const shape: Readonly<Record<string, z.ZodType>> = object.shape;
  return Object.entries(shape);
};
