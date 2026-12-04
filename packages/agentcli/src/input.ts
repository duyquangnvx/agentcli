import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { z } from "zod";

import type { Parsed } from "./command-line.ts";
import { CONFIRM, type Compiled, type Confirm, confirmForm } from "./compile.ts";
import { frameworkError } from "./errors.ts";
import { parseJson } from "./internal/json.ts";
import { asWritten, NotANumber } from "./number-word.ts";
import type { Kind } from "./schema.ts";
import { fieldSchema } from "./shape.ts";

/** Reads piped stdin for `--input -`; undefined when stdin is a terminal, so the call fails instead of waiting. */
export type ReadStdin = (() => Promise<string>) | undefined;

/** Where `--input` reads from: piped stdin for `-`, and the call's working folder for a relative `@file`. */
export interface InputSources {
  readonly readStdin: ReadStdin;
  readonly cwd: string;
}

const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

async function fileText(path: string, cwd: string): Promise<string> {
  try {
    return await readFile(resolve(cwd, path), "utf8");
  } catch (error) {
    const code = errnoOf(error);
    const reason = code === "ENOENT" ? "not found" : `unreadable (${code ?? String(error)})`;
    throw frameworkError("INVALID_INPUT", `--input file ${reason}: ${path}`, { cause: error });
  }
}

async function textOf(spec: string, { readStdin, cwd }: InputSources): Promise<string> {
  if (spec === "-") {
    if (!readStdin) {
      throw frameworkError(
        "STDIN_IS_TTY",
        "--input - needs piped stdin, but stdin is a terminal.",
        {
          hint: "Pipe JSON into the command, or pass --input @file.json.",
        },
      );
    }
    return readStdin();
  }
  return spec.startsWith("@") ? fileText(spec.slice(1), cwd) : spec;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields `--input` names: inline JSON, `@file` or `-` for stdin. */
async function readInput(spec: string, from: InputSources): Promise<Record<string, unknown>> {
  const text = await textOf(spec, from);
  const json = parseJson(text);
  if (json.kind === "not-json") {
    throw frameworkError("INVALID_JSON", "--input is not valid JSON.", {
      hint: "Pass --input @path/to/file.json, or --input - with JSON piped to stdin.",
      cause: json.error,
    });
  }
  const parsed = json.value;
  if (!isRecord(parsed)) throw frameworkError("INVALID_INPUT", "--input must be a JSON object.");
  return { ...parsed };
}

interface Issue {
  readonly flag: string;
  readonly path: string;
  readonly message: string;
}

function invalidInput(issues: readonly Issue[]): never {
  const listed = issues
    .map((i) => `${i.flag}${i.path.includes(".") ? ` (${i.path})` : ""}: ${i.message}`)
    .join("; ");
  throw frameworkError("INVALID_INPUT", `Invalid input: ${listed}.`, { details: { issues } });
}

function itemsOf(kind: Kind, value: unknown): (readonly [string | number, unknown])[] {
  if (Array.isArray(value)) return [...value.entries()];
  return kind === "record" && isRecord(value) ? Object.entries(value) : [];
}

function refuseNotANumbers(command: Compiled, values: Readonly<Record<string, unknown>>): void {
  const issues = command.fields.flatMap(({ key, flag, kind }): Issue[] => {
    const value = values[key];
    const items = itemsOf(kind, value).map(([at, item]) => [`${key}.${at}`, item] as const);
    return [[key, value] as const, ...items].flatMap(([path, item]) =>
      item instanceof NotANumber ? [{ flag, path, message: item.message }] : [],
    );
  });
  if (issues.length) invalidInput(issues);
}

/** Checks the values against the input schema, naming every bad flag at once. */
function checked(
  command: Compiled,
  values: Readonly<Record<string, unknown>>,
): z.output<z.ZodObject> {
  const known = command.fields.map((field) => field.key);
  const unknown = Object.keys(values).filter((key) => !known.includes(key));
  if (unknown.length) {
    throw frameworkError(
      "UNKNOWN_FLAG",
      `Unknown input field(s) in --input: ${unknown.join(", ")}.`,
      {
        hint: `Valid fields: ${known.join(", ")}.`,
        details: { valid: known },
      },
    );
  }
  const result = command.input.safeParse(values);
  if (result.success) return result.data;
  const flagOf = (key: string) => command.fields.find((field) => field.key === key)?.flag ?? key;
  const issues = result.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "");
    const missing = issue.path.length === 1 && values[key] === undefined;
    return {
      flag: flagOf(key),
      path: issue.path.join("."),
      message: missing ? "required" : issue.message,
    };
  });
  return invalidInput(issues);
}

export interface Input {
  /** The values as the caller gave them, before the schema transformed them. */
  readonly given: Readonly<Record<string, unknown>>;
  readonly parsed: z.output<z.ZodObject>;
}

/** A destructive call names its Target in `--confirm`, unless it only previews. */
function requireConfirm({ target }: Confirm, { values, switches }: Parsed, label: string): void {
  if (switches.has("dryRun") || values[CONFIRM] !== undefined) return;
  const form = confirmForm(target);
  throw frameworkError(
    "CONFIRMATION_REQUIRED",
    `"${label}" deletes or irreversibly changes state, so it needs ${form}.`,
    {
      hint: `Run it with --dry-run to see what would change and get the call that makes it, or repeat the ${target.flag.slice(2)} it changes as ${form}.`,
    },
  );
}

/** `--confirm`, parsed through the Target's own schema, must equal the parsed Target. */
function checkConfirm(
  command: Compiled,
  { target }: Confirm,
  confirm: unknown,
  { given, parsed }: Input,
): void {
  if (confirm === undefined) return;
  const { key, flag } = target;
  const restated = fieldSchema(command.input, key)?.safeParse(confirm);
  if (restated?.success && isDeepStrictEqual(restated.data, parsed[key])) return;
  throw frameworkError(
    "CONFIRMATION_MISMATCH",
    `--confirm ${JSON.stringify(confirm)} does not match the Target, ${flag} ${JSON.stringify(given[key])}.`,
    {
      hint: `Check which ${flag.slice(2)} you mean, then repeat it as --confirm.`,
      details: { target: key, value: given[key], confirm },
    },
  );
}

/**
 * The command's input: `--input` merged under the flags, which win, then checked against the schema.
 * A destructive call's `--confirm` is required before `--input` is read and checked against the Target after.
 */
export async function inputOf(
  command: Compiled,
  call: Parsed,
  label: string,
  from: InputSources,
): Promise<Input> {
  const { confirm } = command;
  if (confirm) requireConfirm(confirm, call, label);
  const { [CONFIRM]: restated, ...flags } = call.values;
  refuseNotANumbers(command, flags);
  const input = await merged(command, confirm ? flags : call.values, call.options.input, from);
  if (confirm) checkConfirm(command, confirm, asWritten(restated), input);
  return input;
}

async function merged(
  command: Compiled,
  values: Readonly<Record<string, unknown>>,
  spec: string | undefined,
  from: InputSources,
): Promise<Input> {
  const fromInput = spec === undefined ? {} : await readInput(spec, from);
  const flagOnly = command.flagOnly.filter((key) => Object.hasOwn(fromInput, key));
  if (flagOnly.length) {
    const flags = flagOnly.map((key) => command.fields.find((f) => f.key === key)?.flag ?? key);
    throw frameworkError(
      "UNKNOWN_FLAG",
      `--input cannot set ${flagOnly.join(", ")}; pass ${flags.join(", ")} on the command line.`,
    );
  }
  const given = { ...fromInput, ...values };
  return { given, parsed: checked(command, given) };
}
