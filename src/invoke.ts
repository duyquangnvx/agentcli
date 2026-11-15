import type { z } from "zod";
import { effectOf, isRead, Truncated, type AnyCommand, type Context, type ReadContext } from "./command.js";
import { commandLineOf, toShell } from "./command-line.js";
import { CliError, UsageError } from "./errors.js";
import type { Next } from "./output.js";

export interface Call {
  command: AnyCommand;
  /** Validated input. */
  input: unknown;
  /** The CLI name followed by the command path, e.g. `["todo", "list"]`. */
  prefix: readonly string[];
  dryRun: boolean;
  yes: boolean;
}

export type Outcome = { kind: "dryRun"; changes: unknown } | { kind: "done"; data: unknown; next?: Next };

function conform(schema: z.ZodType, value: unknown, message: string): unknown {
  const checked = schema.safeParse(value);
  if (checked.success) return checked.data;
  const first = checked.error.issues[0];
  throw new CliError("OUTPUT_INVALID", message, {
    hint: "This is a bug in the CLI, not in how it was called.",
    details: { path: first?.path.join("."), message: first?.message },
  });
}

function checkGates({ command, prefix, dryRun, yes }: Call): void {
  const label = prefix.join(" ");
  const effect = effectOf(command);
  if (dryRun && effect === "read") {
    throw new UsageError("DRY_RUN_UNSUPPORTED", `"${label}" only reads, so it has no dry run.`, {
      hint: "Run it without --dry-run; it changes nothing.",
    });
  }
  if (effect === "destructive" && !yes && !dryRun) {
    throw new UsageError("CONFIRMATION_REQUIRED", `"${label}" is destructive and needs confirmation.`, {
      hint: "Re-run with --yes to proceed, or with --dry-run to see what would change.",
    });
  }
}

/** Run one validated call: enforce its effect, run or plan/apply it, and check what it returns. */
export async function invoke(call: Call, ctx: Context): Promise<Outcome> {
  checkGates(call);
  const { command, input, prefix } = call;
  const label = prefix.join(" ");
  const readCtx: ReadContext<unknown> = { ...ctx, truncated: (data, next) => new Truncated(data, next) };

  let result: unknown;
  // Branch on the effect, not on which functions exist, so an untyped command declaring `write` with only `run` fails instead of writing during a dry run.
  if (isRead(command)) {
    result = await command.run(input, readCtx);
  } else {
    const changes: unknown = await command.plan(input, ctx);
    if (call.dryRun) return { kind: "dryRun", changes };
    result = await command.apply(changes, ctx);
  }

  const truncated = result instanceof Truncated ? result : undefined;
  let data = truncated ? truncated.data : result;
  if (command.output) data = conform(command.output, data, `"${label}" returned data that fails its output schema.`);
  if (!truncated) return { kind: "done", data };

  const next = conform(command.input, truncated.next, `"${label}" returned a next input that fails its input schema.`);
  return { kind: "done", data, next: { input: truncated.next, command: toShell([...prefix, ...commandLineOf(command).render(next as Record<string, unknown>)]) } };
}
