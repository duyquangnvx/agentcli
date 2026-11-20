import { inspect, isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { Again, type Command, type Context, type ListInput, Page, Resume } from "./command.ts";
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
import { BUG_HINT, CliError, type ErrorCodes, frameworkError, type WayBack } from "./errors.ts";
import { createFetch, readOnly } from "./fetch.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { openFile } from "./files.ts";
import { inputOf, type ReadStdin } from "./input.ts";
import { type Clock, poll } from "./job.ts";
import type { DryRun, Next, Outcome } from "./output.ts";
import type { CliInfo } from "./package.ts";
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
  /** What `ctx.cli` holds; its name starts every rendered Command Line. */
  readonly cli: CliInfo;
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
  /** What `ctx.clock` holds. */
  readonly clock: Clock;
  /** What a Job Command's wait is measured and slept with: the clock `cli.run` was given, else a monotonic one. */
  readonly waitClock: Clock;
  /** Told once a write job's `apply` started a job, so every way the call ends points back at it. */
  readonly onStarted: (way: WayBack) => void;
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
  /** When the call started, by the runtime's wait clock: a job's wait counts from here. */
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

interface Following {
  readonly status: Compiled;
  /** The status command's input as its `run` takes it, without `wait`. */
  readonly input: z.output<z.ZodObject>;
  readonly waitS: number;
  /** The call that checks on the job, rendered only when the wait ends before the job does. */
  readonly line: () => string;
}

/** Checks the job with the status command until done, the wait ends or the signal fires. */
async function follow(call: Call, { status, input, waitS, line }: Following): Promise<Outcome> {
  const { shape } = status;
  if (shape.kind !== "readJob") {
    throw new Error("A job was followed with a command that is not a read job.");
  }
  const ctx = call.ctxFor(status.uses);
  const check = async (): Promise<unknown> =>
    conform(status, await shape.run(input, ctx), call.label);
  const { runtime } = call;
  call.scope.proceed();
  const polled = await poll(check, shape.done, {
    startedAt: call.startedAt,
    waitS,
    clock: runtime.waitClock,
    signal: runtime.signal,
  });
  const data = projected(polled.status, call.paths);
  return polled.finished
    ? { kind: "done", data }
    : { kind: "done", data, continued: { by: "job", next: { command: line() } } };
}

async function runReadJob(call: Call): Promise<Outcome> {
  const { waitS, rest } = splitWait(call.input);
  return follow(call, {
    status: call.command,
    input: rest,
    waitS,
    line: () => {
      const given = without(call.given, WAIT);
      const issue = commandLineIssue(call.command, given, call.label);
      if (issue) {
        throw frameworkError(
          "INVALID_INPUT",
          `A job still running hands back its call as a Command Line, but this one ${issue}.`,
        );
      }
      return commandLine(call.runtime.cli.name, call.command, given, carriedOf(call));
    },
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
    ? dryRunOf(command, call.given, label, call.runtime.cli.name)
    : undefined;
  call.scope.proceed();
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
  call.scope.proceed();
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
  const cliName = call.runtime.cli.name;
  // The job exists from here, so the way back is recorded before anything that can throw.
  call.runtime.onStarted({
    kind: "raw",
    command: [cliName, ...status.path].join(" "),
    input: resumed.input,
  });
  const given = without(resumed.input, WAIT);
  const issue = commandLineIssue(status, given, label);
  if (issue) {
    throw frameworkError(
      "OUTPUT_INVALID",
      `"${label}" started a job, but the status call it resumes with ${issue}`,
    );
  }
  const line = commandLine(cliName, status, given, carriedOf(call));
  call.runtime.onStarted({ kind: "line", line });
  return follow(call, {
    status,
    input: splitWait(status.input.parse(given)).rest,
    waitS,
    line: () => line,
  });
}

async function runRead(call: Call, shape: ShapeOf<"read">): Promise<Outcome> {
  call.scope.proceed();
  const data: unknown = await shape.run(call.input, call.ctx);
  return { kind: "done", data: projected(conform(call.command, data, call.label), call.paths) };
}

async function runWrite(call: Call, shape: ShapeOf<"write">): Promise<Outcome> {
  const plan = await planned(call, shape.plan, call.input);
  if (plan.kind === "preview") return plan.outcome;
  call.scope.proceed();
  // Only what this call's ctx.again made continues it: a saved or forged Again is plain data.
  const made = new WeakSet<Again>();
  const again = (output: unknown): Again => {
    const marker = new Again(output);
    made.add(marker);
    return marker;
  };
  const ctx = call.command.effect === "write" ? { ...call.ctx, again } : call.ctx;
  const returned: unknown = await shape.apply(plan.changes, ctx);
  const continues = returned instanceof Again && made.has(returned);
  const data = projected(
    conform(call.command, continues ? returned.data : returned, call.label),
    call.paths,
  );
  if (!continues) return { kind: "done", data };
  // apply already ran, so a call that cannot be rendered still ends with its data.
  const issue = commandLineIssue(call.command, call.given, call.label);
  if (issue) {
    call.runtime.log(
      `"${call.label}" is still waiting; repeat it with the same input through --input, since its call ${issue}.`,
    );
    return { kind: "done", data };
  }
  const command = commandLine(call.runtime.cli.name, call.command, call.given, carriedOf(call));
  return { kind: "done", data, continued: { by: "again", next: { command } } };
}

async function runList(call: Call, shape: ShapeOf<"list">): Promise<Outcome> {
  const { command, label, paths } = call;
  const called = listInput(call.input);
  const { limit } = called;
  call.scope.proceed();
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
    continued: page && {
      by: "page",
      next: nextOf(command, call.given, page.cursor, label, call.runtime.cli.name, carriedOf(call)),
    },
  };
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  { values, options, switches }: Parsed,
  label: string,
  runtime: Runtime,
): Promise<Outcome> {
  const startedAt = runtime.waitClock.now();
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
  const fail: Context<ErrorCodes, EnvValues>["fail"] = (
    code,
    message,
    { run, ...failOptions } = {},
  ) => {
    if (!run) return new CliError(code, message, failOptions);
    const line = `Run: ${runtime.commandLine(run.command, run.input)}`;
    return new CliError(code, message, {
      ...failOptions,
      hint: failOptions.hint ? `${failOptions.hint} ${line}` : line,
    });
  };
  return inScope(
    {
      resources,
      replaced: runtime.replaced,
      env,
      fetch,
      signal: runtime.signal,
      clock: runtime.clock,
      cli: runtime.cli,
      fail,
      log: runtime.log,
      cancellation: runtime.cancellation,
    },
    (scope) => {
      const base: Context<ErrorCodes, EnvValues> = {
        env: Object.assign({}, ...env.values()),
        log: runtime.log,
        fetch,
        openFile,
        cli: runtime.cli,
        signal: runtime.signal,
        clock: runtime.clock,
        fail,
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
