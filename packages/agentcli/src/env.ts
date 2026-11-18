import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { z } from "zod";
import type { CompiledEnv, EnvValues } from "./compile.ts";
import { configDir, type EnvSource } from "./config-dir.ts";
import { frameworkError } from "./errors.ts";

const ENV_FILE = ".env";

/** Where `main` reads the env file from. */
export const envFilePath = (cli: { readonly name: string }, env: EnvSource): string =>
  join(configDir(cli, env), ENV_FILE);

// Shells and CI pass an unset secret as an empty value.
const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

async function fileContent(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT") return "";
    throw frameworkError(
      "ENV_FILE_UNREADABLE",
      `Cannot read the env file ${path}${code ? ` (${code})` : ""}.`,
      {
        hint: `Make ${path} a readable file, or remove it and set the variables in the environment.`,
        cause: error,
      },
    );
  }
}

/** The file's variables under the process environment, which wins; an empty process value falls through to the file. */
async function withFile(path: string, source: EnvSource): Promise<EnvSource> {
  const file = parseEnv(await fileContent(path));
  return { ...file, ...Object.fromEntries(Object.entries(source).filter(([, v]) => isSet(v))) };
}

interface Checked {
  readonly values: EnvValues;
  /** Declared variables that are required but not set; never their values. */
  readonly missing: readonly string[];
  /** Declared variables a check failed on otherwise; never their values. */
  readonly invalid: readonly string[];
}

function check(schema: z.ZodObject, source: EnvSource): Checked {
  const names = Object.keys(schema.shape);
  const declared = Object.fromEntries(
    names.flatMap((name) => {
      const value = source[name];
      return isSet(value) ? [[name, value]] : [];
    }),
  );
  let parsed: ReturnType<typeof schema.safeParse>;
  try {
    parsed = schema.safeParse(declared);
  } catch {
    // An author's transform or refinement threw; its message may quote the value, so it is dropped.
    return { values: {}, missing: [], invalid: names };
  }
  if (parsed.success) return { values: parsed.data, missing: [], invalid: [] };
  const on = parsed.error.issues.map((issue) => issue.path[0]);
  const single = on.filter(
    (head): head is string => typeof head === "string" && names.includes(head),
  );
  // An issue not on one declared variable comes from a refinement across them, so it implicates them all.
  const across = on.some((head) => typeof head !== "string" || !names.includes(head));
  return {
    values: {},
    missing: single.filter((name) => !isSet(source[name])),
    invalid: across ? names : single.filter((name) => isSet(source[name])),
  };
}

/** The command's variables, parsed; one failure names every missing or invalid one but never shows a value. */
export async function readEnv(
  env: CompiledEnv,
  processEnv: EnvSource,
  envFile: string | undefined,
): Promise<EnvValues> {
  if (!env.variables.length) return {};
  const source = envFile === undefined ? processEnv : await withFile(envFile, processEnv);
  const checked = env.schemas.map((schema) => check(schema, source));
  const missing = [...new Set(checked.flatMap((c) => c.missing))];
  const invalid = [...new Set(checked.flatMap((c) => c.invalid))];
  if (!missing.length && !invalid.length) {
    return Object.fromEntries(checked.flatMap(({ values }) => Object.entries(values)));
  }

  const described = (list: readonly string[]) =>
    list
      .map((name) => {
        const description = env.variables.find((v) => v.key === name)?.description;
        return description ? `${name} (${description})` : name;
      })
      .join(", ");
  const [code, adjective, verb, list] = missing.length
    ? (["MISSING_ENV", "Missing", "Set", missing] as const)
    : (["ENV_INVALID", "Invalid", "Fix", invalid] as const);
  // A schema's own messages may quote the value, so only names and their state go out.
  throw frameworkError(
    code,
    `${adjective} environment ${list.length === 1 ? "variable" : "variables"}: ${list.join(", ")}.`,
    {
      hint: `${verb} ${described(list)}${envFile ? ` in the environment or in ${envFile}` : ""} and re-run.`,
      details: { missing, invalid },
    },
  );
}
