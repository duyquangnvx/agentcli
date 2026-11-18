import type { Context } from "./command.ts";
import type { Compiled } from "./compile.ts";
import { BUG_HINT, CliError, type ErrorCodes, frameworkError } from "./errors.ts";
import type { Outcome } from "./output.ts";

export interface Runtime {
  readonly log: (message: string) => void;
}

/** Checks the values against the input schema, naming every bad flag at once. */
function inputOf(command: Compiled, values: Readonly<Record<string, unknown>>): unknown {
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
  const { output } = command.definition;
  if (!output) return data;
  const checked = output.safeParse(data);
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
    fail: (code, message, options) => new CliError(code, message, options),
  };
  switch (command.shape.kind) {
    case "read": {
      const data: unknown = await command.definition.run(input, ctx);
      return { kind: "done", data: conform(command, data, label) };
    }
  }
}
