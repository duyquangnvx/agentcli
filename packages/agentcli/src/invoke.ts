import type { Command, Context } from "./command.ts";
import type { Parsed } from "./command-line.ts";
import type { Compiled, EnvValues } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { readEnv } from "./env.ts";
import { BUG_HINT, CliError, type ErrorCodes, frameworkError } from "./errors.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { inputOf, type ReadStdin } from "./input.ts";
import type { Outcome } from "./output.ts";

export interface Runtime {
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

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  { values, options: given }: Parsed,
  label: string,
  runtime: Runtime,
): Promise<Outcome> {
  const paths = given.fields === undefined ? undefined : pathsOf(given.fields);
  if (paths) checkPaths(command.selectable, paths, label);
  const input = await inputOf(command, values, given.input, runtime.readStdin);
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
  }
}
