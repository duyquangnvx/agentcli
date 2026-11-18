import { inspect } from "node:util";
import type { z } from "zod";
import { type Command, type Context, type ListInput, Page } from "./command.ts";
import { type Carried, commandLine, type Parsed } from "./command-line.ts";
import type { Compiled, EnvValues } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { readEnv } from "./env.ts";
import { BUG_HINT, CliError, type ErrorCodes, frameworkError } from "./errors.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { inputOf, type ReadStdin } from "./input.ts";
import type { Next, Outcome } from "./output.ts";
import { commandLineIssue } from "./validate.ts";

export interface Runtime {
  /** The CLI's name, which every rendered Command Line starts with. */
  readonly cliName: string;
  readonly log: (message: string) => void;
  /** The Command Line that calls `command` with `input`, for a hint. */
  readonly commandLine: (command: Command, input: Readonly<Record<string, unknown>>) => string;
  readonly readStdin: ReadStdin;
  readonly env: EnvSource;
  /** The env file a command that declares `env` also reads, under the environment. */
  readonly envFile: string | undefined;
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

function checkLimit(data: unknown, limit: number, label: string): void {
  if (!Array.isArray(data) || data.length <= limit) return;
  throw frameworkError(
    "OUTPUT_INVALID",
    `"${label}" returned ${data.length} items, more than its limit of ${limit}.`,
    { hint: BUG_HINT, details: { limit, returned: data.length } },
  );
}

/** The call that continues a result with `cursor`, checked to parse back to `given` and the cursor. */
function nextOf(
  command: Compiled,
  given: Readonly<Record<string, unknown>>,
  cursor: unknown,
  label: string,
  cliName: string,
  carried: Carried,
): Next {
  if (typeof cursor !== "string" || cursor === "") {
    throw frameworkError(
      "OUTPUT_INVALID",
      `"${label}" returned a cursor that is not a non-empty string: ${inspect(cursor)}.`,
      { hint: BUG_HINT },
    );
  }
  const input = { ...given, cursor };
  const issue = commandLineIssue(command, input, label);
  if (issue) {
    throw frameworkError("OUTPUT_INVALID", `"${label}" returned a next page whose call ${issue}`, {
      hint: BUG_HINT,
    });
  }
  return { command: commandLine(cliName, command, input, carried), cursor };
}

/** The parsed input of a List Command, which its Compiled input gives `limit` and maybe `cursor`. */
function listInput(input: z.output<z.ZodObject>): z.output<z.ZodObject> & ListInput {
  const { limit, cursor } = input;
  if (typeof limit !== "number" || (cursor !== undefined && typeof cursor !== "string")) {
    throw new Error("A List Command's input was parsed without its limit and cursor.");
  }
  return { ...input, limit, ...(cursor === undefined ? {} : { cursor }) };
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  { values, options: given, switches }: Parsed,
  label: string,
  runtime: Runtime,
): Promise<Outcome> {
  const paths = given.fields === undefined ? undefined : pathsOf(given.fields);
  if (paths) checkPaths(command.selectable, paths, label);
  const { given: givenInput, parsed: input } = await inputOf(
    command,
    values,
    given.input,
    runtime.readStdin,
  );
  const env = await readEnv(command.env, runtime.env, runtime.envFile);
  const ctx: Context<ErrorCodes, EnvValues> = {
    env,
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
      const conformed = conform(command, data, label);
      return { kind: "done", data: paths ? project(conformed, paths) : conformed };
    }
    case "list": {
      const called = listInput(input);
      const { limit } = called;
      const data: unknown = await command.shape.run(called, {
        ...ctx,
        page: (items, cursor) => new Page(items, cursor),
      });
      const page = data instanceof Page ? data : undefined;
      const conformed = conform(command, page ? page.items : data, label);
      checkLimit(conformed, limit, label);
      return {
        kind: "done",
        data: paths ? project(conformed, paths) : conformed,
        next:
          page &&
          nextOf(command, givenInput, page.cursor, label, runtime.cliName, {
            fields: paths?.join(","),
            json: switches.has("json"),
          }),
      };
    }
  }
}
