import { z } from "zod";

export const RequirementFields: z.ZodRecord<
  z.ZodString,
  z.ZodUnion<readonly [z.ZodString, z.ZodArray<z.ZodString>]>
> = z.record(z.string(), z.union([z.string(), z.array(z.string())]));

export type RequirementFields = z.output<typeof RequirementFields>;
