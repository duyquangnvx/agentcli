import type { z } from "zod";
import { type AnyCommand, type Context, effectOf, inputOf, isRead, Page } from "./command.ts";
import { type Carried, type CommandPath, commandLineOf } from "./command-line.ts";
import { type EnvSource, envFromFile, readEnv } from "./env.ts";
import { frameworkError } from "./errors.ts";
import { createFetch, readOnly } from "./fetch.ts";
import { openFile } from "./files.ts";
import { collectInput, type Stdin } from "./input.ts";
import type { Next } from "./output.ts";

export interface Call {
  readonly command: AnyCommand;
  readonly values: Readonly<Record<string, unknown>>;
  readonly inputSpec?: string;
  readonly at: CommandPath;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly carried: Carried;
}

export type Outcome =
  | { kind: "dryRun"; changes: unknown }
  | { kind: "done"; data: unknown; next?: Next };

const BUG_HINT = "This is a bug in the CLI, not in how it was called.";

function conform(schema: z.ZodType, value: unknown, message: string): unknown {
  const checked = schema.safeParse(value);
  if (checked.success) return checked.data;
  const first = checked.error.issues[0];
  throw frameworkError("OUTPUT_INVALID", message, {
    hint: BUG_HINT,
    details: { path: first?.path.join("."), message: first?.message },
    cause: checked.error,
  });
}

function checkLimit(items: readonly unknown[], limit: number, label: string): void {
  if (items.length <= limit) return;
  throw frameworkError(
    "OUTPUT_INVALID",
    `"${label}" returned ${items.length} items, more than its limit of ${limit}.`,
    {
      hint: BUG_HINT,
      details: { limit, returned: items.length },
    },
  );
}

function checkGates({ command, dryRun, yes }: Call, label: string): void {
  const effect = effectOf(command);
  if (dryRun && effect === "read") {
    throw frameworkError("DRY_RUN_UNSUPPORTED", `"${label}" only reads, so it has no dry run.`, {
      hint: "Run it without --dry-run; it changes nothing.",
    });
  }
  if (effect === "destructive" && !yes && !dryRun) {
    throw frameworkError(
      "CONFIRMATION_REQUIRED",
      `"${label}" is destructive and needs confirmation.`,
      {
        hint: "Re-run with --yes to proceed, or with --dry-run to see what would change.",
      },
    );
  }
}

export interface Runtime {
  readonly log: Context["log"];
  readonly env: EnvSource;
  /** Read only for a command that declares `env`, so an unreadable file blocks nothing else. */
  readonly envFile?: string;
  readonly fetch: typeof fetch;
  readonly stdin: Stdin;
}

/** Run one call: enforce its effect, then check its input and environment, run or plan/apply it, and check what it returns. */
export async function invoke(call: Call, runtime: Runtime): Promise<Outcome> {
  const { command, at } = call;
  const { label } = at;
  checkGates(call, label);
  const { raw, input } = await collectInput(command, call.inputSpec, call.values, runtime.stdin);
  const source =
    command.env && runtime.envFile ? await envFromFile(runtime.envFile, runtime.env) : runtime.env;
  const ctx: Context<unknown> = {
    log: runtime.log,
    env: readEnv(command.env, source, runtime.envFile),
    fetch: createFetch(runtime.fetch),
    openFile,
  };

  const limit = command.list ? (input as { limit: number }).limit : undefined;
  let result: unknown;
  // Branch on the effect, not on which functions exist, so an untyped command declaring `write` with only `run` fails instead of writing during a dry run.
  if (isRead(command)) {
    result = command.list
      ? await command.run(input, { ...ctx, page: (items, cursor) => new Page(items, cursor) })
      : await command.run(input, ctx);
  } else {
    const changes: unknown = await command.plan(input, {
      ...ctx,
      fetch: readOnly(ctx.fetch),
    });
    if (call.dryRun) return { kind: "dryRun", changes };
    result = await command.apply(changes, ctx);
  }

  const page = result instanceof Page ? result : undefined;
  let data = page ? page.items : result;
  if (command.output)
    data = conform(command.output, data, `"${label}" returned data that fails its output schema.`);
  if (limit !== undefined) checkLimit(data as unknown[], limit, label);
  if (!page) return { kind: "done", data };

  const next = { ...raw, cursor: page.cursor };
  conform(inputOf(command), next, `"${label}" returned a cursor that fails its input schema.`);
  return {
    kind: "done",
    data,
    next: {
      cursor: page.cursor,
      command: commandLineOf(command).show(at.prefix, next, call.carried),
    },
  };
}
