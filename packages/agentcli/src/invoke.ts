import type { z } from "zod";
import type { Command, Context } from "./command.ts";
import type { Compiled } from "./compile.ts";
import { BUG_HINT, CliError, type ErrorCodes, frameworkError } from "./errors.ts";
import type { Outcome } from "./output.ts";

export interface Runtime {
  readonly log: (message: string) => void;
  /** The Command Line that calls `command` with `input`, for a hint. */
  readonly commandLine: (command: Command, input: Readonly<Record<string, unknown>>) => string;
}

/** Checks the values against the input schema, naming every bad flag at once. */
function inputOf(
  command: Compiled,
  values: Readonly<Record<string, unknown>>,
): z.output<z.ZodObject> {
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
  const listed = issues
    .map((i) => `${i.flag}${i.path.includes(".") ? ` (${i.path})` : ""}: ${i.message}`)
    .join("; ");
  throw frameworkError("INVALID_INPUT", `Invalid input: ${listed}.`, { details: { issues } });
}

function conform(command: Compiled, data: unknown, label: string): unknown {
  if (!command.output) return data;
  const checked = command.output.safeParse(data);
  if (checked.success) return checked.data;
  const first = checked.error.issues[0];
  throw frameworkError("OUTPUT_INVALID", `"${label}" returned data that fails its output schema.`, {
    hint: BUG_HINT,
    details: { path: first?.path.join("."), message: first?.message },
    cause: checked.error,
  });
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  values: Readonly<Record<string, unknown>>,
  label: string,
  runtime: Runtime,
): Promise<Outcome> {
  const input = inputOf(command, values);
  const ctx: Context<ErrorCodes> = {
    log: runtime.log,
    fail: (code, message, { run, ...options } = {}) => {
      if (!run) return new CliError(code, message, options);
      const line = `Run: ${runtime.commandLine(run.command, run.input)}`;
      return new CliError(code, message, {
        ...options,
        hint: options.hint ? `${options.hint} ${line}` : line,
      });
    },
  };
  switch (command.shape.kind) {
    case "read": {
      const data: unknown = await command.shape.run(input, ctx);
      return { kind: "done", data: conform(command, data, label) };
    }
  }
}
