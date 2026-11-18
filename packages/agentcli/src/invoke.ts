import { inspect, isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { type Command, type Context, type ListInput, Page } from "./command.ts";
import {
  type Carried,
  commandLine,
  confirmedField,
  confirmedLine,
  confirmForm,
  type Parsed,
} from "./command-line.ts";
import { CONFIRM, type Compiled, type EnvValues, type Shape } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { readEnv } from "./env.ts";
import { BUG_HINT, CliError, type ErrorCodes, frameworkError } from "./errors.ts";
import { createFetch, readOnly } from "./fetch.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { openFile } from "./files.ts";
import { inputOf, type ReadStdin } from "./input.ts";
import type { DryRun, Next, Outcome } from "./output.ts";
import type { Resource } from "./resource.ts";
import type { FieldSpec } from "./schema.ts";
import {
  activeEnv,
  activeResources,
  beforeSignal,
  type Cancellation,
  inScope,
  type Scope,
} from "./scope.ts";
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
  readonly fetch: typeof fetch;
  /** Aborted by SIGINT or SIGTERM, cancelling the call. */
  readonly signal: AbortSignal;
  /** Resources a test replaced, with their fakes. */
  readonly replaced: ReadonlyMap<Resource, unknown>;
  readonly cancellation: Pick<Cancellation, "adopt">;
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

/** The call a dry run hands back: the input as given, with no global flag and with `--confirm` repeating a destructive command's Target, checked to parse back. */
function dryRunOf(
  command: Compiled,
  given: Readonly<Record<string, unknown>>,
  label: string,
  cliName: string,
): DryRun {
  const target = confirmedField(command);
  const call = target ? { ...given, [CONFIRM]: given[target.key] } : given;
  const issue = commandLineIssue(command, call, label);
  if (issue) {
    throw frameworkError(
      "INVALID_INPUT",
      `A dry run hands back its call as a Command Line, but this one ${issue}.`,
    );
  }
  return { command: confirmedLine(cliName, command, call) };
}

/** The parsed input of a List Command, which its Compiled input gives `limit` and maybe `cursor`. */
function listInput(input: z.output<z.ZodObject>): z.output<z.ZodObject> & ListInput {
  const { limit, cursor } = input;
  if (typeof limit !== "number" || (cursor !== undefined && typeof cursor !== "string")) {
    throw new Error("A List Command's input was parsed without its limit and cursor.");
  }
  return { ...input, limit, ...(cursor === undefined ? {} : { cursor }) };
}

/** A destructive call names its Target in `--confirm`, unless it only previews; checked before input. */
function requireConfirm(
  target: FieldSpec,
  values: Parsed["values"],
  switches: Parsed["switches"],
  label: string,
): void {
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

const without = (
  values: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(values).filter(([each]) => each !== key));

/** `--confirm`, parsed through the Target's own schema, must equal the parsed Target. */
function checkConfirm(
  command: Compiled,
  target: FieldSpec,
  confirm: unknown,
  given: Readonly<Record<string, unknown>>,
  input: z.output<z.ZodObject>,
): void {
  if (confirm === undefined) return;
  const { key, flag } = target;
  const parsed = command.input.shape[key]?.safeParse(confirm);
  if (parsed?.success && isDeepStrictEqual(parsed.data, input[key])) return;
  throw frameworkError(
    "CONFIRMATION_MISMATCH",
    `--confirm ${JSON.stringify(confirm)} does not match the Target, ${flag} ${JSON.stringify(given[key])}.`,
    {
      hint: `Check which ${flag.slice(2)} you mean, then repeat it as --confirm.`,
      details: { target: key, value: given[key], confirm },
    },
  );
}

/** A call with its input and environment read, which each runner finishes. */
interface Call {
  readonly command: Compiled;
  readonly label: string;
  readonly runtime: Runtime;
  /** The input as the caller gave it, before the schema transformed it. */
  readonly given: Readonly<Record<string, unknown>>;
  readonly input: z.output<z.ZodObject>;
  readonly ctx: Context<ErrorCodes, EnvValues>;
  readonly paths: readonly string[] | undefined;
  readonly switches: Parsed["switches"];
  readonly scope: Scope;
}

type ShapeOf<K extends Shape["kind"]> = Extract<Shape, { readonly kind: K }>;

const projected = (data: unknown, paths: readonly string[] | undefined): unknown =>
  paths ? project(data, paths) : data;

async function runRead(call: Call, shape: ShapeOf<"read">): Promise<Outcome> {
  const data: unknown = await shape.run(call.input, call.ctx);
  return { kind: "done", data: projected(conform(call.command, data, call.label), call.paths) };
}

async function runWrite(call: Call, shape: ShapeOf<"write">): Promise<Outcome> {
  const { command, label, ctx, paths } = call;
  const dryRun = call.switches.has("dryRun")
    ? dryRunOf(command, call.given, label, call.runtime.cliName)
    : undefined;
  const changes: unknown = await call.scope.planning(async () =>
    shape.plan(call.input, { ...ctx, fetch: readOnly(ctx.fetch) }),
  );
  if (dryRun) return { kind: "dryRun", changes: projected(changes, paths), dryRun };
  const data: unknown = await shape.apply(changes, ctx);
  return { kind: "done", data: projected(conform(command, data, label), paths) };
}

async function runList(call: Call, shape: ShapeOf<"list">): Promise<Outcome> {
  const { command, label, paths } = call;
  const called = listInput(call.input);
  const { limit } = called;
  const data: unknown = await shape.run(called, {
    ...call.ctx,
    page: (items, cursor) => new Page(items, cursor),
  });
  const page = data instanceof Page ? data : undefined;
  const conformed = conform(command, page ? page.items : data, label);
  checkLimit(conformed, limit, label);
  return {
    kind: "done",
    data: projected(conformed, paths),
    next:
      page &&
      nextOf(command, call.given, page.cursor, label, call.runtime.cliName, {
        fields: paths?.join(","),
        json: call.switches.has("json"),
      }),
  };
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  { values, options, switches }: Parsed,
  label: string,
  runtime: Runtime,
): Promise<Outcome> {
  const paths = options.fields === undefined ? undefined : pathsOf(options.fields);
  // A dry run prints the changes, which no schema describes.
  if (paths && !switches.has("dryRun")) checkPaths(command.selectable, paths, label);
  const target = confirmedField(command);
  if (target) requireConfirm(target, values, switches, label);
  const flags = target ? without(values, CONFIRM) : values;
  const { given, parsed: input } = await beforeSignal(
    inputOf(command, flags, options.input, runtime.readStdin),
    runtime.signal,
  );
  if (target) checkConfirm(command, target, values[CONFIRM], given, input);
  const resources = activeResources(command, runtime.replaced);
  const env = await beforeSignal(
    readEnv(activeEnv(command, resources), runtime.env, runtime.envFile),
    runtime.signal,
  );
  const fetch = createFetch(runtime.fetch, runtime.signal);
  return inScope(
    {
      resources,
      replaced: runtime.replaced,
      env,
      fetch,
      signal: runtime.signal,
      log: runtime.log,
      cancellation: runtime.cancellation,
    },
    (scope) => {
      const ctx: Context<ErrorCodes, EnvValues> = {
        ...scope.values(command.uses),
        env: Object.assign({}, ...env.values()),
        log: runtime.log,
        fetch,
        openFile,
        signal: runtime.signal,
        fail: (code, message, { run, ...failOptions } = {}) => {
          if (!run) return new CliError(code, message, failOptions);
          const line = `Run: ${runtime.commandLine(run.command, run.input)}`;
          return new CliError(code, message, {
            ...failOptions,
            hint: failOptions.hint ? `${failOptions.hint} ${line}` : line,
          });
        },
      };
      const call: Call = { command, label, runtime, given, input, ctx, paths, switches, scope };
      switch (command.shape.kind) {
        case "read":
          return runRead(call, command.shape);
        case "list":
          return runList(call, command.shape);
        case "write":
          return runWrite(call, command.shape);
      }
    },
  );
}
