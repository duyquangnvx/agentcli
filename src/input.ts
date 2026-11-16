import { readFile } from "node:fs/promises";
import { type AnyCommand, inputOf } from "./command.ts";
import { commandLineOf } from "./command-line.ts";
import { frameworkError } from "./errors.ts";

/** Content for `--input -`; undefined when stdin is a terminal. */
export type Stdin = string | (() => Promise<string>) | undefined;

/** Parse the value of `--input`: inline JSON, `@file` or `-` for stdin. */
async function readInput(spec: string, stdin: Stdin): Promise<Record<string, unknown>> {
  let text: string;
  if (spec === "-") {
    if (stdin === undefined) {
      throw frameworkError("STDIN_IS_TTY", "--input - needs piped stdin, but none is available.", {
        hint: "Pipe JSON into the command, pass it inline, or use --input @file.json.",
      });
    }
    text = typeof stdin === "function" ? await stdin() : stdin;
  } else if (spec.startsWith("@")) {
    const path = spec.slice(1);
    text = await readFile(path, "utf8").catch((error: unknown) => {
      const code = error instanceof Error && "code" in error ? String(error.code) : String(error);
      const reason = code === "ENOENT" ? "not found" : `unreadable (${code})`;
      throw frameworkError("INVALID_INPUT", `--input file ${reason}: ${path}`, {
        cause: error,
      });
    });
  } else {
    text = spec;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw frameworkError("INVALID_JSON", "--input is not valid JSON.", {
      hint: "Pass a JSON object inline, @path/to/file.json, or - to read stdin.",
      cause: error,
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw frameworkError("INVALID_INPUT", "--input must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Checks against the schema, naming every bad flag at once. */
function validateInput(command: AnyCommand, raw: Readonly<Record<string, unknown>>): unknown {
  const line = commandLineOf(command);
  const known = new Set(line.fields.map((f) => f.key));
  const unknown = Object.keys(raw).filter((key) => !known.has(key));
  if (unknown.length) {
    throw frameworkError("UNKNOWN_FLAG", `Unknown input field(s): ${unknown.join(", ")}.`, {
      hint: `Valid fields: ${[...known].join(", ")}.`,
    });
  }
  const result = inputOf(command).safeParse(raw);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "");
    const missing = issue.path.length === 1 && raw[key] === undefined;
    return {
      flag: line.flagOf(key),
      path: issue.path.join("."),
      message: missing ? "required" : issue.message,
    };
  });
  throw frameworkError(
    "INVALID_INPUT",
    `Invalid input: ${issues.map((i) => `${i.flag}${i.path.includes(".") ? ` (${i.path})` : ""}: ${i.message}`).join("; ")}.`,
    { details: { issues } },
  );
}

export interface Collected {
  /** As given, before the input schema parsed it, so it spells back to the same call. */
  readonly raw: Readonly<Record<string, unknown>>;
  readonly input: unknown;
}

/** Merges `--input` under the flags, which override it, and validates the result. */
export async function collectInput(
  command: AnyCommand,
  spec: string | undefined,
  values: Readonly<Record<string, unknown>>,
  stdin: Stdin,
): Promise<Collected> {
  const fromInput = spec === undefined ? {} : await readInput(spec, stdin);
  const raw = { ...fromInput, ...values };
  return { raw, input: validateInput(command, raw) };
}
