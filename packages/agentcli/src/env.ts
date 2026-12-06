import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";

import type { z } from "zod";

import { ConfigDirEnv, configDir, type EnvSource } from "./config-dir.ts";
import { frameworkError } from "./errors.ts";
import { errnoOf } from "./internal/guards.ts";
import { withAbsoluteHome } from "./internal/home.ts";
import { agreeing } from "./internal/sentence.ts";
import { type FieldSpec, fieldsFrom } from "./schema.ts";

const ENV_FILE = ".env";

export type EnvValues = Readonly<Record<string, unknown>>;

/** The environment a command reads, joined from every declaration it takes part in. */
export interface CompiledEnv {
  /** Parsed one by one, so a refinement across one declaration's variables keeps working. */
  readonly schemas: readonly z.ZodObject[];
  /** Every variable, once. */
  readonly variables: readonly FieldSpec[];
}

export function envOf(schemas: readonly z.ZodObject[]): CompiledEnv {
  const byName = new Map(
    schemas.flatMap(fieldsFrom).map((variable) => [variable.key, variable] as const),
  );
  return { schemas, variables: [...byName.values()] };
}

/** Where `main` reads the env file from. */
export const envFilePath = (cli: { readonly name: string }, env: EnvSource): string =>
  join(configDir(cli, env), ENV_FILE);

// Shells and CI pass an unset secret as an empty value.
export const isSet = (value: string | undefined): value is string =>
  value !== undefined && value !== "";

async function fileContent(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT" || code === "ENOTDIR") return "";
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

/** Where a set variable's value comes from: the process environment, which wins, or the env file at `path`. `matchesFile` is true when the env file holds the same value. */
export type EnvOrigin =
  | { readonly from: "environment"; readonly matchesFile: boolean }
  | { readonly from: "env-file"; readonly path: string };

interface Layers {
  readonly processEnv: EnvSource;
  readonly file: EnvSource;
  readonly envFile: string | undefined;
  readonly cwd: string;
}

const CONFIG_DIR_VARIABLES: ReadonlySet<string> = new Set(Object.keys(ConfigDirEnv.shape));

const withoutConfigDirVariables = (file: EnvSource): EnvSource =>
  Object.fromEntries(Object.entries(file).filter(([name]) => !CONFIG_DIR_VARIABLES.has(name)));

async function layersOf(
  processEnv: EnvSource,
  envFile: string | undefined,
  cwd: string,
): Promise<Layers> {
  const file =
    envFile === undefined ? {} : withoutConfigDirVariables(parseEnv(await fileContent(envFile)));
  return { processEnv, file, envFile, cwd };
}

const mergedOf = ({ processEnv, file, envFile, cwd }: Layers): EnvSource =>
  withAbsoluteHome(
    envFile === undefined
      ? processEnv
      : { ...file, ...Object.fromEntries(Object.entries(processEnv).filter(([, v]) => isSet(v))) },
    cwd,
  );

const originIn =
  ({ processEnv, file, envFile }: Layers) =>
  (name: string): EnvOrigin | undefined => {
    const fromProcess = processEnv[name];
    const fromFile = file[name];
    if (isSet(fromProcess)) return { from: "environment", matchesFile: fromFile === fromProcess };
    if (envFile !== undefined && isSet(fromFile)) return { from: "env-file", path: envFile };
    return undefined;
  };

/** The env file's variables under the process environment, which wins; an empty process value falls through to the file. */
export async function envSource(
  processEnv: EnvSource,
  envFile: string | undefined,
  cwd: string,
): Promise<EnvSource> {
  return mergedOf(await layersOf(processEnv, envFile, cwd));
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
    // oxlint-disable-next-line eslint/preserve-caught-error -- an author's transform or refinement threw, and its message may quote the value, so it is dropped
  } catch {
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

export interface ReadEnv {
  readonly values: ReadonlyMap<z.ZodObject, EnvValues>;
  readonly from: (name: string) => EnvOrigin | undefined;
}

const NO_ENV: ReadEnv = { values: new Map(), from: () => undefined };

/** Each declaration's variables, parsed, and where each came from; one failure names every missing or invalid one but never shows a value. */
export async function readEnv(
  env: CompiledEnv,
  processEnv: EnvSource,
  envFile: string | undefined,
  cwd: string,
): Promise<ReadEnv> {
  if (!env.variables.length) return NO_ENV;
  const layers = await layersOf(processEnv, envFile, cwd);
  const source = mergedOf(layers);
  const checked = env.schemas.map((schema) => check(schema, source));
  const missing = [...new Set(checked.flatMap((c) => c.missing))];
  const invalid = [...new Set(checked.flatMap((c) => c.invalid))];
  if (!missing.length && !invalid.length) {
    return {
      values: new Map(env.schemas.map((schema, i) => [schema, checked[i]?.values ?? {}])),
      from: originIn(layers),
    };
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
    `${adjective} environment ${agreeing(list, "variable", "variables")}: ${list.join(", ")}.`,
    {
      hint: `${verb} ${described(list)}${envFile ? ` in the environment or in ${envFile}` : ""} and re-run.`,
      details: { missing, invalid },
    },
  );
}
