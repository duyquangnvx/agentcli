import type { z } from "zod";
import type { AnyCommand } from "./command.js";
import { UsageError } from "./errors.js";
import { type FieldSpec, fieldsFrom } from "./schema.js";

export type EnvSource = Readonly<Record<string, string | undefined>>;

export const envFields = (command: AnyCommand): FieldSpec[] =>
  command.env ? fieldsFrom(command.env) : [];

/** Parse the declared variables out of the process environment, failing as a Usage Error that names every bad one but never shows a value. */
export function readEnv(
  schema: z.ZodObject | undefined,
  source: EnvSource,
): unknown {
  if (!schema) return {};
  const fields = fieldsFrom(schema);
  // An empty value is how shells and CI pass an unset secret, so it counts as missing.
  const declared = Object.fromEntries(
    fields
      .map((field) => [field.key, source[field.key]] as const)
      .filter(([, value]) => value !== undefined && value !== ""),
  );
  const parsed = schema.safeParse(declared);
  if (parsed.success) return parsed.data;

  const present = fields.map((f) => f.key).filter((key) => key in declared);
  // An issue without a path comes from a refinement across variables, so it implicates every one that is set.
  const names = new Set(
    parsed.error.issues.flatMap((issue) =>
      issue.path.length ? [String(issue.path[0])] : present,
    ),
  );
  const missing = [...names].filter((name) => !(name in declared));
  const invalid = [...names].filter((name) => name in declared);
  const withDescriptions = (list: readonly string[]) =>
    list
      .map((name) => {
        const description = fields.find((f) => f.key === name)?.description;
        return description ? `${name} (${description})` : name;
      })
      .join(", ");
  // Custom issue messages may embed the value, so only the variable names and their state go out.
  const details = { missing, invalid };
  const [code, adjective, verb, list] = missing.length
    ? (["MISSING_ENV", "Missing", "Set", missing] as const)
    : (["ENV_INVALID", "Invalid", "Fix", invalid] as const);
  throw new UsageError(
    code,
    `${adjective} environment ${list.length === 1 ? "variable" : "variables"}: ${list.join(", ")}.`,
    { hint: `${verb} ${withDescriptions(list)} and re-run.`, details },
  );
}
