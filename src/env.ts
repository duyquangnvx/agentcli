import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { z } from "zod";
import type { AnyCommand } from "./command.js";
import { CliError, ExitCode, UsageError } from "./errors.js";
import { type FieldSpec, fieldsFrom } from "./schema.js";
import { isErrnoException } from "./util.js";

export type EnvSource = Readonly<Record<string, string | undefined>>;

const isSet = (value: string | undefined): value is string =>
  value !== undefined && value !== "";

async function contentOf(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return "";
    throw new CliError(
      "ENV_FILE_UNREADABLE",
      `Cannot read the env file ${path}${isErrnoException(error) ? ` (${error.code})` : ""}.`,
      {
        hint: `Make ${path} a readable file, or remove it and set the variables in the environment.`,
        exitCode: ExitCode.permission,
        cause: error,
      },
    );
  }
}

export function envFilePath(
  name: string,
  source: EnvSource,
  home: string,
): string {
  const { XDG_CONFIG_HOME } = source;
  const base = isSet(XDG_CONFIG_HOME) ? XDG_CONFIG_HOME : join(home, ".config");
  return join(base, name, ".env");
}

/** The file's variables under the process environment, which wins; an empty process value falls through to the file. */
export async function envFromFile(
  path: string,
  source: EnvSource,
): Promise<EnvSource> {
  const file = parseEnv(await contentOf(path));
  const set = Object.entries(source).filter(([, value]) => isSet(value));
  return { ...file, ...Object.fromEntries(set) };
}

export const envFields = (command: AnyCommand): FieldSpec[] =>
  command.env ? fieldsFrom(command.env) : [];

/** Parse the declared variables out of the source, failing as a Usage Error that names every bad one but never shows a value. */
export function readEnv(
  schema: z.ZodObject | undefined,
  source: EnvSource,
  envFile?: string,
): unknown {
  if (!schema) return {};
  const fields = fieldsFrom(schema);
  // An empty value is how shells and CI pass an unset secret, so it counts as missing.
  const declared = Object.fromEntries(
    fields
      .map((field) => [field.key, source[field.key]] as const)
      .filter(([, value]) => isSet(value)),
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
    {
      hint: `${verb} ${withDescriptions(list)}${envFile ? ` in the environment or in ${envFile}` : ""} and re-run.`,
      details,
    },
  );
}
