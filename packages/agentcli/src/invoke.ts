import { inspect } from "node:util";

import type { z } from "zod";

import type { CalledInput, JobParts, ListParts, Parts, Values } from "./called-input.ts";
import type { Clock } from "./clock.ts";
import { type Carried, type HandedBack, handBack, type Parsed } from "./command-line.ts";
import { Again, type Command, type Context, Page, Resume } from "./command.ts";
import type { Compiled, Shape } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { beforeSignal, type CallDeadline } from "./deadline.ts";
import { type EnvValues, readEnv } from "./env.ts";
import {
  BUG_HINT,
  CliError,
  classify,
  type ErrorCodes,
  frameworkError,
  type WayBack,
} from "./errors.ts";
import {
  type Exported,
  ExportFailed,
  exportFailure,
  type ExportPage,
  exportPages,
} from "./export.ts";
import { createFetch } from "./fetch.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { firstIssue } from "./first-issue.ts";
import { checkerOf, inputOf, type ReadStdin } from "./input.ts";
import { jsonOrUndefined } from "./internal/json.ts";
import type { CallSurroundings } from "./internal/surroundings.ts";
import { poll } from "./job.ts";
import type { AppliedPart, DryRun, Next, Outcome } from "./outcome.ts";
import type { SaveFileContext } from "./output-file.ts";
import { type Destination, destinationOf } from "./output-folder.ts";
import { printable } from "./output.ts";
import type { CliInfo } from "./package.ts";
import type { Resource } from "./resource.ts";
import { activeEnv, activeResources, inScope, type Scope } from "./scope.ts";

/** An answer to the words, with the text a person sees on a TTY in place of the JSON. */
export interface Reply {
  readonly outcome: Outcome;
  readonly render?: ((data: unknown) => string) | undefined;
}

/** What surrounds one call of a command: the process under `main`, the options under `cli.run`, and where it reports what it started and changed. */
export interface Runtime {
  readonly cli: CliInfo;
  readonly log: (message: string) => void;
  readonly readStdin: ReadStdin;
  readonly env: EnvSource;
  /** The env file a command that declares `env` also reads, under the environment. */
  readonly envFile: string | undefined;
  readonly fetch: typeof fetch;
  /** Aborted by SIGINT or SIGTERM, cancelling the call. */
  readonly signal: AbortSignal;
  /** Resources a test replaced, with their fakes. */
  readonly replaced: ReadonlyMap<Resource, unknown>;
  readonly deadline: Pick<CallDeadline, "adopt" | "track" | "disposing">;
  /** What `ctx.clock` holds. */
  readonly clock: Clock;
  /** What a Job Command's wait is measured and slept with: the clock `cli.run` was given, else a monotonic one. */
  readonly waitClock: Clock;
  readonly surroundings: CallSurroundings;
  readonly cwd: string;
  /** The Compiled command of a definition in this CLI, as `ctx.commandLine` names it. */
  readonly compiledOf: (definition: Command) => Compiled | undefined;
  readonly started: (way: WayBack) => void;
  readonly applied: (part: AppliedPart | undefined) => void;
}

function jsonOf(value: unknown): string | undefined {
  try {
    return JSON.stringify(value, (_key, each: unknown) => printable(each));
    // oxlint-disable-next-line eslint/preserve-caught-error -- what the value threw may quote its data or throw again, so it is dropped
  } catch {
    return undefined;
  }
}

function appliedPart(schema: z.ZodType, value: unknown, label: string): AppliedPart {
  const reported = `The Applied Part "${label}" reported`;
  const checked = schema.safeParse(value);
  if (!checked.success) {
    return {
      kind: "invalid",
      why: `${reported} fails its applied schema at ${firstIssue(checked.error)}; it was left out.`,
    };
  }
  const json = jsonOf(checked.data);
  return json === undefined
    ? { kind: "invalid", why: `${reported} cannot be serialised; it was left out.` }
    : { kind: "valid", value: jsonOrUndefined(json) };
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

function itemsWithin(data: unknown, limit: number, label: string): readonly unknown[] {
  if (!Array.isArray(data)) {
    throw frameworkError(
      "OUTPUT_INVALID",
      `"${label}" is a List Command, so it must return an array of items, got ${inspect(data)}.`,
      { hint: BUG_HINT },
    );
  }
  if (data.length <= limit) return data;
  throw frameworkError(
    "OUTPUT_INVALID",
    `"${label}" returned ${data.length} items, more than its limit of ${limit}.`,
    { hint: BUG_HINT, details: { limit, returned: data.length } },
  );
}

function lineOf(handed: HandedBack): string {
  if ("failure" in handed) throw handed.failure;
  return handed.line;
}

/** The call that continues a result with `cursor`, checked to parse back to the call with the cursor. */
function nextOf(
  command: Compiled,
  parts: ListParts,
  cursor: unknown,
  label: string,
  carried: Carried,
): Next {
  const checked = cursorOf(cursor, label);
  const line = lineOf(handBack(command, parts.next(checked), { kind: "next" }, carried));
  return { command: line, cursor: checked };
}

function cursorOf(cursor: unknown, label: string): string {
  if (typeof cursor === "string" && cursor !== "") return cursor;
  throw frameworkError(
    "OUTPUT_INVALID",
    `"${label}" returned a cursor that is not a non-empty string: ${inspect(cursor)}.`,
    { hint: BUG_HINT },
  );
}

/** A call with its input and environment read, which each runner finishes. */
interface Call {
  readonly command: Compiled;
  readonly label: string;
  readonly runtime: Runtime;
  /** When the call started, by the runtime's wait clock: a job's wait counts from here. */
  readonly startedAt: number;
  readonly ctx: Context<ErrorCodes, EnvValues> & SaveFileContext;
  readonly paths: readonly string[] | undefined;
  readonly scope: Scope;
  readonly carried: Carried;
}

type ShapeOf<K extends Shape["kind"]> = Extract<Shape, { readonly kind: K }>;

type Dispatch =
  | { readonly kind: "read"; readonly shape: ShapeOf<"read">; readonly parts: Parts }
  | { readonly kind: "list"; readonly shape: ShapeOf<"list">; readonly parts: ListParts }
  | {
      readonly kind: "readJob";
      readonly shape: ShapeOf<"readJob">;
      readonly parts: JobParts;
      readonly line: string;
    }
  | {
      readonly kind: "write";
      readonly shape: ShapeOf<"write">;
      readonly parts: Parts;
      readonly dryRun: DryRun | undefined;
    }
  | {
      readonly kind: "writeJob";
      readonly shape: ShapeOf<"writeJob">;
      readonly parts: JobParts;
      readonly dryRun: DryRun | undefined;
    };

async function dispatchOf(
  command: Compiled,
  parsed: Parsed,
  label: string,
  runtime: Runtime,
  carried: Carried,
): Promise<Dispatch> {
  const from = { readStdin: runtime.readStdin, cwd: runtime.cwd };
  const read = async <P extends Parts>(called: CalledInput<P>): Promise<P> =>
    beforeSignal(inputOf(called, parsed, label, from), runtime.signal);
  // The call a dry run hands back: the input as given, with no global flag.
  const dryRunOf = (given: Values): DryRun | undefined =>
    parsed.switches.has("dryRun")
      ? { command: lineOf(handBack(command, given, { kind: "dryRun" }, carried)) }
      : undefined;
  const { shape } = command;
  switch (shape.kind) {
    case "read":
      return { kind: "read", shape, parts: await read(shape.called) };
    case "list":
      return { kind: "list", shape, parts: await read(shape.called) };
    case "readJob": {
      const parts = await read(shape.called);
      const line = lineOf(handBack(command, parts.recheck, { kind: "wait" }, carried));
      return { kind: "readJob", shape, parts, line };
    }
    case "write": {
      const parts = await read(shape.called);
      return { kind: "write", shape, parts, dryRun: dryRunOf(parts.given) };
    }
    case "writeJob": {
      const parts = await read(shape.called);
      return { kind: "writeJob", shape, parts, dryRun: dryRunOf(parts.given) };
    }
  }
}

const projected = (data: unknown, paths: readonly string[] | undefined): unknown =>
  paths ? project(data, paths) : data;

interface Following {
  readonly status: Compiled;
  readonly shape: ShapeOf<"readJob">;
  /** The status command's input as its `run` takes it. */
  readonly input: Values;
  readonly waitS: number;
  /** The call that checks on the job, handed back when the wait ends before the job does. */
  readonly line: string;
}

/** Checks the job with the status command until done, the wait ends or the signal fires. */
async function follow(
  call: Call,
  { status, shape, input, waitS, line }: Following,
): Promise<Outcome> {
  const ctx = call.scope.context(status.uses);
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
    : { kind: "done", data, continued: { by: "job", next: { command: line } } };
}

/** `plan`'s changes, or the dry run's outcome when the call only previews them. */
type Planned =
  | { readonly kind: "apply"; readonly changes: unknown }
  | { readonly kind: "preview"; readonly outcome: Outcome };

async function planned(
  call: Call,
  plan: ShapeOf<"write">["plan"],
  input: Values,
  dryRun: DryRun | undefined,
): Promise<Planned> {
  const { ctx } = call;
  call.scope.proceed();
  const changes: unknown = await call.scope.planning(async () => plan(input, ctx));
  return dryRun
    ? {
        kind: "preview",
        outcome: { kind: "dryRun", changes: projected(changes, call.paths), dryRun },
      }
    : { kind: "apply", changes };
}

async function runWriteJob(
  call: Call,
  shape: ShapeOf<"writeJob">,
  parts: JobParts,
  dryRun: DryRun | undefined,
): Promise<Outcome> {
  const { label } = call;
  const plan = await planned(call, shape.plan, parts.own, dryRun);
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
  call.runtime.started({
    kind: "raw",
    command: [cliName, ...status.path].join(" "),
    input: resumed.input,
  });
  const { called } = status.shape;
  const given = called.resumedBy(parts.given, resumed.input);
  const line = lineOf(handBack(status, given, { kind: "resume", by: label }, call.carried));
  call.runtime.started({ kind: "line", line });
  return follow(call, {
    status,
    shape: status.shape,
    input: called.split(given, checkerOf(called), label).own,
    waitS: parts.waitS,
    line,
  });
}

async function runRead(call: Call, shape: ShapeOf<"read">, parts: Parts): Promise<Outcome> {
  call.scope.proceed();
  const data: unknown = await shape.run(parts.own, call.ctx);
  return { kind: "done", data: projected(conform(call.command, data, call.label), call.paths) };
}

async function runWrite(
  call: Call,
  shape: ShapeOf<"write">,
  parts: Parts,
  dryRun: DryRun | undefined,
): Promise<Outcome> {
  const plan = await planned(call, shape.plan, parts.own, dryRun);
  if (plan.kind === "preview") return plan.outcome;
  call.scope.proceed();
  // Only what this call's ctx.again made continues it: a saved or forged Again is plain data.
  const made = new WeakSet<object>();
  const again = (output: unknown): Again => {
    const marker = new Again(output);
    made.add(marker);
    return marker;
  };
  const { applied: schema } = shape;
  const ctx = {
    ...call.ctx,
    ...(call.command.effect === "write" ? { again } : {}),
    ...(schema
      ? {
          applied: (value: unknown): void => {
            call.runtime.applied(appliedPart(schema, value, call.label));
          },
        }
      : {}),
  };
  const returned: unknown = await shape.apply(plan.changes, ctx);
  call.runtime.applied(undefined);
  const continues = returned instanceof Again && made.has(returned);
  const data = projected(
    conform(call.command, continues ? returned.data : returned, call.label),
    call.paths,
  );
  if (!continues) return { kind: "done", data };
  // apply already ran, so a call that cannot be rendered still ends with its data.
  const handed = handBack(call.command, parts.given, { kind: "again" }, call.carried);
  if ("failure" in handed) {
    call.runtime.log(handed.failure.message);
    return { kind: "done", data };
  }
  return { kind: "done", data, continued: { by: "again", next: { command: handed.line } } };
}

async function runList(call: Call, shape: ShapeOf<"list">, parts: ListParts): Promise<Outcome> {
  const { command, label, paths } = call;
  const { limit } = parts.own;
  call.scope.proceed();
  const data: unknown = await shape.run(parts.own, {
    ...call.ctx,
    page: (items, cursor) => new Page(items, cursor),
  });
  const page = data instanceof Page ? data : undefined;
  const conformed = conform(command, page ? page.items : data, label);
  const items = itemsWithin(conformed, limit, label);
  return {
    kind: "done",
    data: projected(items, paths),
    continued: page && {
      by: "page",
      next: nextOf(command, parts, page.cursor, label, call.carried),
    },
  };
}

async function runExport(
  call: Call,
  shape: ShapeOf<"list">,
  parts: ListParts,
  { folder, total }: Extract<Destination, { readonly kind: "exports" }>,
): Promise<Outcome> {
  const { command, label, paths, runtime } = call;
  const ctx = { ...call.ctx, page: <T>(items: T, cursor: string) => new Page(items, cursor) };
  const page = async (limit: number, cursor: string | undefined): Promise<ExportPage> => {
    const data: unknown = await shape.run(parts.page(limit, cursor), ctx);
    const paged = data instanceof Page ? data : undefined;
    const conformed = conform(command, paged ? paged.items : data, label);
    const items = itemsWithin(conformed, limit, label);
    return {
      items: items.map((item) => projected(item, paths)),
      cursor: paged && cursorOf(paged.cursor, label),
    };
  };
  call.scope.proceed();
  let exported: Exported;
  try {
    exported = await exportPages({
      folder,
      commandPath: command.path,
      label,
      clock: runtime.clock,
      signal: runtime.signal,
      total,
      pageSize: shape.limit,
      cursor: parts.own.cursor,
      page,
    });
  } catch (error) {
    if (!(error instanceof ExportFailed)) throw error;
    const { cursor } = error.progress;
    const failure = classify(error.cause, command.errors, label);
    const resume =
      error.resumable && failure.code !== "INTERNAL"
        ? lineOf(
            handBack(
              command,
              cursor === undefined ? parts.given : parts.next(cursor),
              { kind: "next" },
              call.carried,
            ),
          )
        : undefined;
    return { kind: "failed", failure: exportFailure(failure, error.progress, resume) };
  }
  const { count, file, cursor } = exported;
  return {
    kind: "done",
    data: { count, file },
    continued:
      cursor === undefined
        ? undefined
        : {
            by: "page",
            next: nextOf(command, parts, cursor, label, call.carried),
          },
  };
}

function runDispatched(call: Call, dispatch: Dispatch, destination: Destination): Promise<Outcome> {
  switch (dispatch.kind) {
    case "read":
      return runRead(call, dispatch.shape, dispatch.parts);
    case "list":
      return destination.kind === "exports"
        ? runExport(call, dispatch.shape, dispatch.parts, destination)
        : runList(call, dispatch.shape, dispatch.parts);
    case "readJob":
      return follow(call, {
        status: call.command,
        shape: dispatch.shape,
        input: dispatch.parts.own,
        waitS: dispatch.parts.waitS,
        line: dispatch.line,
      });
    case "write":
      return runWrite(call, dispatch.shape, dispatch.parts, dispatch.dryRun);
    case "writeJob":
      return runWriteJob(call, dispatch.shape, dispatch.parts, dispatch.dryRun);
  }
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
export async function invoke(
  command: Compiled,
  parsed: Parsed,
  label: string,
  runtime: Runtime,
): Promise<Reply> {
  const { options, switches } = parsed;
  const startedAt = runtime.waitClock.now();
  const paths = options.fields === undefined ? undefined : pathsOf(options.fields);
  // A dry run prints the changes, which no schema describes.
  if (paths && !switches.has("dryRun")) checkPaths(command.selectable, paths, label);
  const carried: Carried = {
    cliName: runtime.cli.name,
    fields: paths?.join(","),
    json: switches.has("json"),
  };
  const dispatch = await dispatchOf(command, parsed, label, runtime, carried);
  const resources = activeResources(command, runtime.replaced);
  const env = await beforeSignal(
    readEnv(activeEnv(command, resources), runtime.env, runtime.envFile, runtime.cwd),
    runtime.signal,
  );
  const destination = await destinationOf({
    files: dispatch.parts.files,
    savesFiles: command.savesFiles,
    commandPath: command.path,
    label,
    bin: runtime.cli.name,
    cwd: runtime.cwd,
    env: runtime.env,
    envFile: runtime.envFile,
    clock: runtime.clock,
    signal: runtime.signal,
  });
  const fail: Context<ErrorCodes, EnvValues>["fail"] = (code, message, options) =>
    new CliError(code, message, options);
  const commandLine = (definition: Command, called: Readonly<Record<string, unknown>>): string => {
    const named = runtime.compiledOf(definition);
    if (!named) {
      throw frameworkError(
        "OUTPUT_INVALID",
        "ctx.commandLine names a command that is not in this CLI.",
        { hint: BUG_HINT },
      );
    }
    const handed = handBack(
      named,
      called,
      { kind: "commandLine" },
      {
        cliName: runtime.cli.name,
        fields: undefined,
        json: false,
      },
    );
    if ("failure" in handed) throw handed.failure;
    return handed.line;
  };
  const outcome = await inScope(
    {
      resources,
      replaced: runtime.replaced,
      env: env.values,
      envFrom: env.from,
      saveFile: destination.saveFile,
      input: dispatch.parts.resources,
      effect: command.effect,
      surroundings: runtime.surroundings,
      cwd: runtime.cwd,
      shared: {
        log: runtime.log,
        fetch: createFetch(runtime.fetch, runtime.signal, runtime.cli),
        signal: runtime.signal,
        clock: runtime.clock,
        cli: runtime.cli,
        fail,
        commandLine,
      },
      deadline: runtime.deadline,
    },
    (scope) => {
      const call: Call = {
        command,
        label,
        runtime,
        startedAt,
        ctx: scope.context(command.uses),
        paths,
        scope,
        carried,
      };
      return runDispatched(call, dispatch, destination);
    },
  );
  return {
    outcome,
    render: paths || destination.kind === "exports" ? undefined : command.render,
  };
}
