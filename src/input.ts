import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type { AnyCommand } from "./command.js";
import { UsageError } from "./errors.js";
import type { FieldSpec } from "./parse.js";

/** Content for `--input -`; undefined when stdin is a terminal. */
export type Stdin = string | (() => Promise<string>) | undefined;

/** Parse the value of `--input`: inline JSON, `@file` or `-` for stdin. */
export async function readInput(spec: string, stdin: Stdin): Promise<Record<string, unknown>> {
  let text: string;
  if (spec === "-") {
    if (stdin === undefined) {
      throw new UsageError("STDIN_IS_TTY", "--input - needs piped stdin, but none is available.", {
        hint: "Pipe JSON into the command, pass it inline, or use --input @file.json.",
      });
    }
    text = typeof stdin === "function" ? await stdin() : stdin;
  } else if (spec.startsWith("@")) {
    text = await readFile(spec.slice(1), "utf8").catch(() => {
      throw new UsageError("INVALID_INPUT", `--input file not found: ${spec.slice(1)}`);
    });
  } else {
    text = spec;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UsageError("INVALID_JSON", "--input is not valid JSON.", {
      hint: "Pass a JSON object inline, @path/to/file.json, or - to read stdin.",
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UsageError("INVALID_INPUT", "--input must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Check the merged flags and --input against the schema, naming every bad flag at once. */
export function validateInput(command: AnyCommand, fields: FieldSpec[], raw: Record<string, unknown>): unknown {
  const known = new Set(fields.map((f) => f.key));
  const unknown = Object.keys(raw).filter((key) => !known.has(key));
  if (unknown.length) {
    throw new UsageError("UNKNOWN_FLAG", `Unknown input field(s): ${unknown.join(", ")}.`, {
      hint: `Valid fields: ${[...known].join(", ")}.`,
    });
  }
  const result = (command.input as z.ZodObject).safeParse(raw);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "");
    const field = fields.find((f) => f.key === key);
    const missing = issue.path.length === 1 && raw[key] === undefined;
    return {
      flag: field?.flag ?? key,
      path: issue.path.join("."),
      message: missing ? "required" : issue.message,
    };
  });
  throw new UsageError(
    "INVALID_INPUT",
    `Invalid input: ${issues.map((i) => `${i.flag}${i.path.includes(".") ? ` (${i.path})` : ""}: ${i.message}`).join("; ")}.`,
    { details: { issues } },
  );
}
