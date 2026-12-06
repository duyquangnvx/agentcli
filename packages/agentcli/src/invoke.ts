import { inspect } from "node:util";

import type { z } from "zod";

import type { Clock } from "./clock.ts";
import {
  type Carried,
  GROUP_GRAMMAR,
  type HandedBack,
  handBack,
  type Parsed,
  read,
  resolve,
} from "./command-line.ts";
import {
  Again,
  type Command,
  type CommandTree,
  type Context,
  isCommand,
  type ListInput,
  Page,
  Resume,
} from "./command.ts";
import { type Compiled, type Shape, WAIT } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { beforeSignal, type CallDeadline, Cancelled } from "./deadline.ts";
import { type EnvValues, type ReadEnv, readEnv } from "./env.ts";
import {
  BUG_HINT,
  CliError,
  classify,
  type ErrorCodes,
  frameworkError,
  type WayBack,
} from "./errors.ts";
import {
  EXPORT,
  EXPORT_LIMIT,
  type Exported,
  ExportFailed,
  OUTPUT_DIR_HINT,
  strayOutputDir,
  exportFailure,
  type ExportPage,
  exportPages,
} from "./export.ts";
import { createFetch } from "./fetch.ts";
import { checkPaths, pathsOf, project } from "./fields.ts";
import { firstIssue } from "./first-issue.ts";
import type { SwitchName } from "./global-flags.ts";
import { inputOf, type ReadStdin } from "./input.ts";
import { jsonOrUndefined } from "./internal/json.ts";
import { OUTPUT_DIR_ENV } from "./internal/output-file-names.ts";
import type { CallSurroundings } from "./internal/surroundings.ts";
import { poll } from "./job.ts";
import type { AppliedPart, DryRun, Next, Outcome } from "./outcome.ts";
import {
  OUTPUT_DIR,
  OutputDirEnv,
  outputFolder,
  type SaveFileContext,
  saverOf,
  undeclaredSaver,
} from "./output-file.ts";
import { printable } from "./output.ts";
import type { CliInfo } from "./package.ts";
import type { Resource } from "./resource.ts";
import { activeEnv, activeResources, inScope, type Scope } from "./scope.ts";

/** What surrounds one call: the process under `main`, the options under `cli.run`. */
export interface CallHost {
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
  readonly deadline: CallDeadline;
  /** What `ctx.clock` holds. */
  readonly clock: Clock;
  /** What a Job Command's wait is measured and slept with: the clock `cli.run` was given, else a monotonic one. */
  readonly waitClock: Clock;
  readonly failedBeforeCall?: CliError | undefined;
  readonly surroundings: CallSurroundings;
  readonly cwd: string;
}

/** An answer to the words, with the text a person sees on a TTY in place of the JSON. */
export interface Reply {
  readonly outcome: Outcome;
  readonly render?: ((data: unknown) => string) | undefined;
}

/** The CLI a call runs in, and its answers given without running a command: help, `--schema`, `--version`; `commandReply` gives none when the command is to run. */
export interface Catalog {
  readonly cli: CliInfo;
  readonly commands: CommandTree;
  readonly compiledAt: (path: readonly string[]) => Compiled | undefined;
  /** The Compiled command of a definition in this CLI, as `ctx.commandLine` names it. */
  readonly compiledOf: (definition: Command) => Compiled | undefined;
  readonly groupReply: (
    path: readonly string[],
    switches: ReadonlySet<SwitchName>,
    envFile: string | undefined,
  ) => Reply;
  readonly commandReply: (
    command: Compiled,
    switches: ReadonlySet<SwitchName>,
    envFile: string | undefined,
  ) => Reply | undefined;
}

/**
 * Everything a call learnt, however it ended; the Cancel Grace running out loses none of it.
 * `path` holds the words that named a command or group as far as they resolved, `command` the command they named,
 * `wayBack` the way back to a job a write job's `apply` started, `applied` the Applied Part `apply` last reported, and
 * `dryRun` whether `--dry-run` was read.
 */
export interface CallRecord extends Reply {
  readonly path: readonly string[];
  readonly command: Compiled | undefined;
  readonly wayBack: WayBack | undefined;
  readonly applied: AppliedPart | undefined;
  readonly dryRun: boolean;
}

type Learnt = Omit<CallRecord, keyof Reply>;

interface Runtime extends Omit<CallHost, "deadline" | "failedBeforeCall"> {
  readonly cli: CliInfo;
  readonly compiledOf: Catalog["compiledOf"];
  readonly deadline: Pick<CallDeadline, "adopt" | "track" | "disposing">;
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

/** The call that continues a result with `cursor`, checked to parse back to `given` and the cursor. */
function nextOf(
  command: Compiled,
  given: Readonly<Record<string, unknown>>,
  cursor: unknown,
  label: string,
  carried: Carried,
): Next {
  const checked = cursorOf(cursor, label);
  const line = lineOf(handBack(command, { ...given, cursor: checked }, { kind: "next" }, carried));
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

const without = (
  values: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(values).filter(([each]) => each !== key));

const resourceKeys = (command: Compiled): ReadonlySet<string> =>
  new Set(command.fields.flatMap((field) => (field.owner === "resource" ? [field.key] : [])));

function splitResourceInput(
  command: Compiled,
  values: Readonly<Record<string, unknown>>,
): { readonly own: Record<string, unknown>; readonly resources: Record<string, unknown> } {
  const keys = resourceKeys(command);
  const entries = Object.entries(values);
  return {
    own: Object.fromEntries(entries.filter(([key]) => !keys.has(key))),
    resources: Object.fromEntries(entries.filter(([key]) => keys.has(key))),
  };
}

/** The parsed input of a List Command, which its Compiled input gives `limit` and maybe `cursor`. */
function listInput(input: z.output<z.ZodObject>): z.output<z.ZodObject> & ListInput {
  const { limit, cursor } = input;
  if (typeof limit !== "number" || (cursor !== undefined && typeof cursor !== "string")) {
    throw new Error("A List Command's input was parsed without its limit and cursor.");
  }
  return { ...input, limit, ...(cursor === undefined ? {} : { cursor }) };
}

const outputDirOf = (
  values: Readonly<Record<string, unknown>>,
): { readonly [OUTPUT_DIR]?: string } => {
  const dir = values[OUTPUT_DIR];
  return typeof dir === "string" ? { [OUTPUT_DIR]: dir } : {};
};

async function folderFor(
  flag: string | undefined,
  env: ReadEnv,
  runtime: Runtime,
): Promise<string> {
  const fromEnv = env.values.get(OutputDirEnv)?.[OUTPUT_DIR_ENV];
  return beforeSignal(
    outputFolder({
      flag,
      env: typeof fromEnv === "string" ? fromEnv : undefined,
      cwd: runtime.cwd,
      bin: runtime.cli.name,
    }),
    runtime.signal,
  );
}

function saverFor(
  command: Compiled,
  folder: string | undefined,
  label: string,
  runtime: Runtime,
): SaveFileContext["saveFile"] {
  if (!command.savesFiles || folder === undefined) return undeclaredSaver(label);
  return saverOf({
    folder,
    commandPath: command.path,
    clock: runtime.clock,
    signal: runtime.signal,
  });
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
  readonly ctx: Context<ErrorCodes, EnvValues> & SaveFileContext;
  readonly paths: readonly string[] | undefined;
  readonly switches: Parsed["switches"];
  readonly scope: Scope;
  readonly carried: Carried;
  /** The call's own Command Line, checked before any work: a dry run's, or a read job's for when its wait ends. */
  readonly ownLine: string | undefined;
}

type ShapeOf<K extends Shape["kind"]> = Extract<Shape, { readonly kind: K }>;

const projected = (data: unknown, paths: readonly string[] | undefined): unknown =>
  paths ? project(data, paths) : data;

function ownLineOf(
  command: Compiled,
  given: Readonly<Record<string, unknown>>,
  switches: Parsed["switches"],
  carried: Carried,
): string | undefined {
  if (command.shape.kind === "readJob") {
    return lineOf(handBack(command, without(given, WAIT), { kind: "wait" }, carried));
  }
  // The call a dry run hands back: the input as given, with no global flag.
  return switches.has("dryRun")
    ? lineOf(handBack(command, given, { kind: "dryRun" }, carried))
    : undefined;
}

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
  /** The call that checks on the job, handed back when the wait ends before the job does. */
  readonly line: string;
}

/** Checks the job with the status command until done, the wait ends or the signal fires. */
async function follow(call: Call, { status, input, waitS, line }: Following): Promise<Outcome> {
  const { shape } = status;
  if (shape.kind !== "readJob") {
    throw new Error("A job was followed with a command that is not a read job.");
  }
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

async function runReadJob(call: Call): Promise<Outcome> {
  const { waitS, rest } = splitWait(call.input);
  const line = call.ownLine;
  if (line === undefined) throw new Error("A read job was called without its Command Line.");
  return follow(call, { status: call.command, input: rest, waitS, line });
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
  const { ctx } = call;
  const dryRun: DryRun | undefined =
    call.ownLine === undefined ? undefined : { command: call.ownLine };
  call.scope.proceed();
  const changes: unknown = await call.scope.planning(async () => plan(input, ctx));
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
  call.runtime.started({
    kind: "raw",
    command: [cliName, ...status.path].join(" "),
    input: resumed.input,
  });
  const carriedFlags = Object.fromEntries(
    Object.entries(splitResourceInput(call.command, call.given).resources).filter(([key]) =>
      resourceKeys(status).has(key),
    ),
  );
  const outputDir = status.savesFiles ? outputDirOf(call.given) : {};
  const given = { ...carriedFlags, ...outputDir, ...without(resumed.input, WAIT) };
  const line = lineOf(handBack(status, given, { kind: "resume", by: label }, call.carried));
  call.runtime.started({ kind: "line", line });
  return follow(call, {
    status,
    input: splitResourceInput(status, splitWait(status.input.parse(given)).rest).own,
    waitS,
    line,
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
  const handed = handBack(call.command, call.given, { kind: "again" }, call.carried);
  if ("failure" in handed) {
    call.runtime.log(handed.failure.message);
    return { kind: "done", data };
  }
  return { kind: "done", data, continued: { by: "again", next: { command: handed.line } } };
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
  const items = itemsWithin(conformed, limit, label);
  return {
    kind: "done",
    data: projected(items, paths),
    continued: page && {
      by: "page",
      next: nextOf(command, call.given, page.cursor, label, call.carried),
    },
  };
}

async function runExport(call: Call, shape: ShapeOf<"list">, folder: string): Promise<Outcome> {
  const { command, label, paths, runtime } = call;
  const called = listInput(call.input);
  const ctx = { ...call.ctx, page: <T>(items: T, cursor: string) => new Page(items, cursor) };
  const page = async (limit: number, cursor: string | undefined): Promise<ExportPage> => {
    const data: unknown = await shape.run(
      { ...without(called, "cursor"), limit, ...(cursor === undefined ? {} : { cursor }) },
      ctx,
    );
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
      total: call.given.limit === undefined ? EXPORT_LIMIT : called.limit,
      pageSize: shape.limit,
      cursor: called.cursor,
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
              cursor === undefined ? call.given : { ...call.given, cursor },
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
            next: nextOf(command, call.given, cursor, label, call.carried),
          },
  };
}

/** One call of a resolved command, from its parsed values to how it ended. Throws what it cannot finish. */
async function invoke(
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
  const { given, parsed: parsedInput } = await beforeSignal(
    inputOf(command, parsed, label, { readStdin: runtime.readStdin, cwd: runtime.cwd }),
    runtime.signal,
  );
  const { own, resources: resourceInput } = splitResourceInput(command, parsedInput);
  const input = without(without(own, OUTPUT_DIR), EXPORT);
  const exporting = command.shape.kind === "list" && own[EXPORT] === true;
  if (command.shape.kind === "list" && strayOutputDir(own, command.savesFiles)) {
    throw frameworkError("INVALID_INPUT", `"${label}" got --output-dir without --export.`, {
      hint: OUTPUT_DIR_HINT,
      details: { flag: "--output-dir" },
    });
  }
  const carried: Carried = {
    cliName: runtime.cli.name,
    fields: paths?.join(","),
    json: switches.has("json"),
  };
  const ownLine = ownLineOf(command, given, switches, carried);
  const resources = activeResources(command, runtime.replaced);
  const env = await beforeSignal(
    readEnv(activeEnv(command, resources), runtime.env, runtime.envFile, runtime.cwd),
    runtime.signal,
  );
  const folder =
    command.savesFiles || exporting
      ? await folderFor(outputDirOf(own)[OUTPUT_DIR], env, runtime)
      : undefined;
  const saveFile = saverFor(command, folder, label, runtime);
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
      env: new Map([...env.values].filter(([schema]) => schema !== OutputDirEnv)),
      envFrom: env.from,
      saveFile,
      input: resourceInput,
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
        given,
        input,
        ctx: scope.context(command.uses),
        paths,
        switches,
        scope,
        carried,
        ownLine,
      };
      switch (command.shape.kind) {
        case "read":
          return runRead(call, command.shape);
        case "list":
          return exporting && folder !== undefined
            ? runExport(call, command.shape, folder)
            : runList(call, command.shape);
        case "readJob":
          return runReadJob(call);
        case "write":
          return runWrite(call, command.shape);
        case "writeJob":
          return runWriteJob(call, command.shape);
      }
    },
  );
  return { outcome, render: paths || exporting ? undefined : command.render };
}

export const labelOf = (cli: CliInfo, path: readonly string[]): string =>
  [cli.name, ...path].join(" ");

async function answer(
  argv: readonly string[],
  catalog: Catalog,
  host: CallHost,
  learn: (facts: Partial<Learnt>) => void,
): Promise<Reply> {
  const { cli } = catalog;
  let command: Compiled | undefined;
  let path: readonly string[] = [];
  try {
    const resolved = resolve(catalog.commands, argv, cli.name);
    const { node, rest } = resolved;
    path = resolved.path;
    const label = labelOf(cli, path);
    command = isCommand(node) ? catalog.compiledAt(path) : undefined;
    learn({ path, command });
    const words = read(command ?? GROUP_GRAMMAR, rest, label);
    learn({ dryRun: (words.ok ? words.parsed.switches : words.switches).has("dryRun") });
    if (!words.ok) throw words.failure;
    const { parsed } = words;
    const switches = resolved.helpAlias
      ? new Set<SwitchName>([...parsed.switches, "help"])
      : parsed.switches;
    if (!command) return catalog.groupReply(path, switches, host.envFile);
    const reply = catalog.commandReply(command, switches, host.envFile);
    if (reply) return reply;
    return await invoke(command, parsed, label, {
      ...host,
      cli,
      compiledOf: catalog.compiledOf,
      started: (wayBack) => learn({ wayBack }),
      applied: (applied) => learn({ applied }),
    });
  } catch (error) {
    if (error instanceof Cancelled) return { outcome: { kind: "cancelled", signal: error.signal } };
    const failure = classify(error, command?.errors ?? {}, labelOf(cli, path));
    return { outcome: { kind: "failed", failure } };
  }
}

/**
 * Runs one call to its end and returns its record: the command's outcome, or `CANCELLED` once the deadline's
 * Cancel Grace runs out first, with all the call learnt until then. Never throws, and stops the Cancel Grace before it returns.
 */
export async function call(
  argv: readonly string[],
  catalog: Catalog,
  host: CallHost,
): Promise<CallRecord> {
  let learnt: Learnt = {
    path: [],
    command: undefined,
    wayBack: undefined,
    applied: undefined,
    dryRun: false,
  };
  const learn = (facts: Partial<Learnt>): void => {
    learnt = { ...learnt, ...facts };
  };
  const recordOf = (reply: Reply): CallRecord => ({ ...learnt, ...reply });
  try {
    if (host.failedBeforeCall) {
      const failure = classify(host.failedBeforeCall, {}, catalog.cli.name);
      return recordOf({ outcome: { kind: "failed", failure } });
    }
    return await Promise.race([
      answer(argv, catalog, host, learn).then(recordOf),
      host.deadline.expired.then((outcome) => recordOf({ outcome })),
    ]);
  } finally {
    host.deadline.stop();
  }
}
