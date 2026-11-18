import { inspect, isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { type Command, type Context, type ListInput, Page, Resume } from "./command.ts";
import {
  type Carried,
  commandLine,
  confirmedField,
  confirmedLine,
  confirmForm,
  type Parsed,
} from "./command-line.ts";
import { CONFIRM, type Compiled, type EnvValues, type Shape, type Used, WAIT } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { readEnv } from "./env.ts";
import { BUG_HINT, CliError, type ErrorCodes, frameworkError, JobStarted } from "./errors.ts";
import { createFetch, readOnly } from "./fetch.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { openFile } from "./files.ts";
import { inputOf, type ReadStdin } from "./input.ts";
import { type Clock, poll } from "./job.ts";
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
  /** What a Job Command's wait is measured and slept with. */
  readonly clock: Clock;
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
  /** When the call started, by the runtime's clock: a job's wait counts from here. */
  readonly startedAt: number;
  /** The input as the caller gave it, before the schema transformed it. */
  readonly given: Readonly<Record<string, unknown>>;
  readonly input: z.output<z.ZodObject>;
  readonly ctx: Context<ErrorCodes, EnvValues>;
  /** The Context of a command with these `uses`, as a write job's status command gets it. */
  readonly ctxFor: (uses: readonly Used[]) => Context<ErrorCodes, EnvValues>;
  readonly paths: readonly string[] | undefined;
  readonly switches: Parsed["switches"];
  readonly scope: Scope;
}

type ShapeOf<K extends Shape["kind"]> = Extract<Shape, { readonly kind: K }>;

const projected = (data: unknown, paths: readonly string[] | undefined): unknown =>
  paths ? project(data, paths) : data;

const carriedOf = (call: Call): Carried => ({
  fields: call.paths?.join(","),
  json: call.switches.has("json"),
});

/** `--wait`, which the Compiled input of a Job Command parses. */
function splitWait(input: z.output<z.ZodObject>): {
  readonly waitS: number;
  readonly rest: z.output<z.ZodObject>;
} {
  const { [WAIT]: waitS, ...rest } = input;
  if (typeof waitS !== "number") throw new Error("A Job Command's input was parsed without wait.");
  return { waitS, rest };
}

/** The call that checks on the job again: the status command with `given`, and the global flags the call kept. */
function statusLine(
  call: Call,
  status: Compiled,
  given: Readonly<Record<string, unknown>>,
  fail: (issue: string) => CliError,
): string {
  const input = without(given, WAIT);
  const issue = commandLineIssue(status, input, call.label);
  if (issue) throw fail(issue);
  return commandLine(call.runtime.cliName, status, input, carriedOf(call));
}

interface Following {
  readonly status: Compiled;
  /** The status command's input as given, before its schema transformed it. */
  readonly given: Readonly<Record<string, unknown>>;
  readonly input: z.output<z.ZodObject>;
  readonly waitS: number;
  /** The call that checks on the job, once `apply` started it; a read job's is rendered only if needed. */
  readonly line: () => string;
  readonly started: boolean;
}

/** Checks the job with the status command until done, the wait ends or the signal fires. */
async function follow(call: Call, following: Following): Promise<Outcome> {
  const { status, input, waitS, line, started } = following;
  const { shape } = status;
  if (shape.kind !== "readJob")
    throw new Error("A job was followed with a command that is not a read job.");
  const ctx = call.ctxFor(status.uses);
  const check = async (): Promise<unknown> =>
    conform(status, await shape.run(input, ctx), call.label);
  const { runtime } = call;
  let polled: Awaited<ReturnType<typeof poll>>;
  try {
    polled = await poll(check, shape.done, {
      startedAt: call.startedAt,
      waitS,
      clock: runtime.clock,
      signal: runtime.signal,
    });
  } catch (error) {
    throw started ? new JobStarted(error, line()) : error;
  }
  const data = projected(polled.status, call.paths);
  return polled.finished
    ? { kind: "done", data }
    : { kind: "done", data, next: { command: line() } };
}

async function runReadJob(call: Call): Promise<Outcome> {
  const { waitS, rest } = splitWait(call.input);
  return follow(call, {
    status: call.command,
    given: call.given,
    input: rest,
    waitS,
    started: false,
    line: () =>
      statusLine(call, call.command, call.given, (issue) =>
        frameworkError(
          "INVALID_INPUT",
          `A job still running hands back its call as a Command Line, but this one ${issue}.`,
        ),
      ),
  });
}

/** `plan`'s changes, or the dry run's outcome when the call only previews them. */
type Planned =
  | { readonly kind: "apply"; readonly changes: unknown }
  | { readonly kind: "preview"; readonly outcome: Outcome };

async function planned(
  call: Call,
  plan: ShapeOf<"write">["plan"],
  input: z.output<z.ZodObject>,
): Promise<Planned> {
  const { command, label, ctx } = call;
  const dryRun = call.switches.has("dryRun")
    ? dryRunOf(command, call.given, label, call.runtime.cliName)
    : undefined;
  const changes: unknown = await call.scope.planning(async () =>
    plan(input, { ...ctx, fetch: readOnly(ctx.fetch) }),
  );
  return dryRun
    ? {
        kind: "preview",
        outcome: { kind: "dryRun", changes: projected(changes, call.paths), dryRun },
      }
    : { kind: "apply", changes };
}

async function runWriteJob(call: Call, shape: ShapeOf<"writeJob">): Promise<Outcome> {
  const { label } = call;
  const { waitS, rest } = splitWait(call.input);
  const plan = await planned(call, shape.plan, rest);
  if (plan.kind === "preview") return plan.outcome;
  const resumed: unknown = await shape.apply(plan.changes, {
    ...call.ctx,
    resume: (input) => new Resume(input),
  });
  if (!(resumed instanceof Resume)) {
    throw frameworkError(
      "OUTPUT_INVALID",
      `"${label}" starts a job, so its apply must return ctx.resume(statusInput), got ${inspect(resumed)}.`,
      { hint: BUG_HINT },
    );
  }
  const status = shape.resume;
  const line = statusLine(call, status, resumed.input, (issue) =>
    frameworkError(
      "OUTPUT_INVALID",
      `"${label}" started a job, but the status call it resumes with ${issue}`,
      { hint: BUG_HINT },
    ),
  );
  return follow(call, {
    status,
    given: resumed.input,
    input: status.input.parse(resumed.input),
    waitS,
    started: true,
    line: () => line,
  });
}

async function runRead(call: Call, shape: ShapeOf<"read">): Promise<Outcome> {
  const data: unknown = await shape.run(call.input, call.ctx);
  return { kind: "done", data: projected(conform(call.command, data, call.label), call.paths) };
}

async function runWrite(call: Call, shape: ShapeOf<"write">): Promise<Outcome> {
  const plan = await planned(call, shape.plan, call.input);
  if (plan.kind === "preview") return plan.outcome;
  const data: unknown = await shape.apply(plan.changes, call.ctx);
  return { kind: "done", data: projected(conform(call.command, data, call.label), call.paths) };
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
      nextOf(command, call.given, page.cursor, label, call.runtime.cliName, carriedOf(call)),
  };
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  { values, options, switches }: Parsed,
  label: string,
  runtime: Runtime,
): Promise<Outcome> {
  const startedAt = runtime.clock.now();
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
      const base: Context<ErrorCodes, EnvValues> = {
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
      const ctxFor = (uses: readonly Used[]): Context<ErrorCodes, EnvValues> => ({
        ...scope.values(uses),
        ...base,
      });
      const call: Call = {
        command,
        label,
        runtime,
        startedAt,
        given,
        input,
        ctx: ctxFor(command.uses),
        ctxFor,
        paths,
        switches,
        scope,
      };
      switch (command.shape.kind) {
        case "read":
          return runRead(call, command.shape);
        case "list":
          return runList(call, command.shape);
        case "readJob":
          return runReadJob(call);
        case "write":
          return runWrite(call, command.shape);
        case "writeJob":
          return runWriteJob(call, command.shape);
      }
    },
  );
}
