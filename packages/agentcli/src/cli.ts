import { createConnection, Socket } from "node:net";
import { text } from "node:stream/consumers";
import { isatty } from "node:tty";

import { callerOf, type Ended, type Host } from "./call.ts";
import { type Clock, monotonicClock, systemClock } from "./clock.ts";
import type { CommandTree } from "./command.ts";
import { compileTree } from "./compile.ts";
import type { EnvSource } from "./config-dir.ts";
import { SIGNAL_EXIT, type SignalName, signalOf } from "./deadline.ts";
import { envFilePath } from "./env.ts";
import { type CliError, frameworkError } from "./errors.ts";
import type { CliDescription } from "./help.ts";
import type { ReadStdin } from "./input.ts";
import { errnoOf } from "./internal/guards.ts";
import { homeFolder, withUserHome } from "./internal/home.ts";
import { READY_BYTE, READY_SOCKET_VARIABLE, readySocketOf } from "./internal/ready.ts";
import type { Relaunch } from "./internal/surroundings.ts";
import type { DryRun, Next } from "./outcome.ts";
import type { ErrorBody } from "./output.ts";
import { type CliInfo, type CliPackage, readPackage } from "./package.ts";
import { fetchThroughEnvProxy } from "./proxy.ts";
import type { Replacement } from "./resource.ts";
import type { OnRunEnd } from "./run-end.ts";
import { cliDescriptionIssues, commandIssues } from "./validate.ts";

/** A CLI's version, given as is, or read with its docs folder from the nearest `package.json` above `packageFrom`, usually `import.meta.url`. */
export type CliConfig = {
  readonly name: string;
  /** One line on what the CLI is for, after its name and version in root help and in `--schema`. */
  readonly description?: string;
  readonly registry?: string;
  readonly commands: CommandTree;
  readonly onRunEnd?: OnRunEnd;
} & (
  | { readonly version: string; readonly packageFrom?: never }
  | { readonly packageFrom: string | URL; readonly version?: never }
);

export interface RunOptions {
  /** Text for a person instead of JSON, as when stdout is a terminal. Default false. */
  readonly isTTY?: boolean;
  readonly columns?: number;
  /** What `--input -` reads, as piped stdin. Unset, stdin is a terminal and `--input -` fails. */
  readonly stdin?: string;
  /** The process environment the call sees. Default empty. */
  readonly env?: EnvSource;
  /** An env file a command that declares `env` also reads; the environment wins. Unset, no file is read. */
  readonly envFile?: string;
  /** What `ctx.fetch` sends with, to fake the server. Default the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Cancels the call, as `main` does on SIGINT or SIGTERM; abort it with `"SIGINT"` or `"SIGTERM"` as the reason. */
  readonly signal?: AbortSignal;
  /** Resources to swap for fakes: `[replace(db, fakeDb)]`. */
  readonly resources?: readonly Replacement[];
  /** What `ctx.clock` and a Job Command's wait read the time and sleep with, to run a long wait instantly. Default the system clock. */
  readonly clock?: Clock;
  readonly cwd?: string;
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** What stdout holds when the call succeeded in JSON mode; `null` when there is no data. */
  readonly data?: unknown;
  /** The Error Line's body when the call failed in JSON mode. */
  readonly error?: ErrorBody;
  /** The call that continues the result, when it has more, in JSON mode. */
  readonly next?: Next;
  /** The call a dry run hands back, in JSON mode. */
  readonly dryRun?: DryRun;
}

export interface Cli {
  /** Runs one call in-process without touching `process`. Use this in tests. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  /** The bin's entry point: reads `process.argv`, writes to stdout and stderr, and exits the process with the call's exit code. */
  main(argv?: readonly string[]): Promise<void>;
  /** What root `--schema` prints. */
  schema(): CliDescription;
  readonly info: CliInfo;
}

function knownPackage(config: CliConfig): CliPackage {
  if (config.packageFrom === undefined) {
    const info = {
      name: config.name,
      version: config.version,
      packageName: null,
      packageDir: null,
      registry: config.registry ?? null,
      docs: null,
      changelog: null,
    };
    return { kind: "read", info, docs: null };
  }
  return readPackage(config.name, config.packageFrom, config.registry);
}

const issueSection = (title: string, issues: readonly string[]): string[] =>
  issues.length ? [title, ...issues.map((issue) => `  ${issue}`)] : [];

const stdinOf = (stdin: string | undefined): ReadStdin =>
  stdin === undefined ? undefined : async () => stdin;

export function createCli(config: CliConfig): Cli {
  const known = knownPackage(config);
  const tree = compileTree(config.commands);
  const issues = [
    ...cliDescriptionIssues(config.description),
    ...tree.issues,
    ...commandIssues(config.commands, tree),
  ];
  if (issues.length > 0 || known.kind === "invalid") {
    throw new Error(
      [
        ...issueSection("Invalid command definitions:", issues),
        ...issueSection("Invalid package.json:", known.kind === "invalid" ? known.issues : []),
      ].join("\n"),
    );
  }
  const cli = known.info;
  const caller = callerOf({
    cli,
    description: config.description,
    docs: known.docs,
    commands: config.commands,
    tree,
    onRunEnd: config.onRunEnd,
  });

  return {
    info: cli,
    schema: caller.schema,

    async run(argv, options = {}) {
      const err: string[] = [];
      const env = options.env ?? {};
      const cwd = options.cwd ?? process.cwd();
      const { stdout, stderr, ...ended } = await caller.call(argv, {
        isTTY: options.isTTY ?? false,
        columns: options.columns,
        relaunch: undefined,
        home: homeFolder(env, cwd),
        readStdin: stdinOf(options.stdin),
        env,
        envFile: options.envFile,
        sendWith: () => options.fetch ?? fetch,
        signal: options.signal ?? new AbortController().signal,
        replaced: new Map(
          (options.resources ?? []).map(({ resource, value }) => [resource, value]),
        ),
        clock: options.clock ?? systemClock,
        waitClock: options.clock ?? monotonicClock,
        cwd,
        log: (line) => err.push(line),
      });
      return { ...ended, stdout: stdout.join("\n"), stderr: [...err, ...stderr].join("\n") };
    },

    async main(argv = process.argv.slice(2)) {
      guardOutput(process.stdout);
      guardOutput(process.stderr);
      const cancel = new AbortController();
      // A second signal means the caller will not wait for dispose.
      const onSignal = (signal: SignalName) => {
        if (cancel.signal.aborted) process.exit(SIGNAL_EXIT[signal]);
        cancel.abort(signal);
      };
      const onSigint = () => onSignal("SIGINT");
      const onSigterm = () => onSignal("SIGTERM");
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);
      const readySocket = process.env[READY_SOCKET_VARIABLE];
      Reflect.deleteProperty(process.env, READY_SOCKET_VARIABLE);
      const notReady =
        readySocket === undefined ? undefined : await signalReady(readySocket, cancel.signal);
      // A signal while output waits on a reader ends the call, as a cancelled one ends.
      const settled = async (stream: NodeJS.WriteStream): Promise<void> => {
        if ((await flushedWithin(stream, cancel.signal)) === "signal") {
          process.exit(SIGNAL_EXIT[signalOf(cancel.signal)]);
        }
      };
      const write = (stream: NodeJS.WriteStream) => (line: string) => stream.write(`${line}\n`);
      const env = withUserHome(process.env, process.cwd());
      try {
        const host: Host = {
          isTTY: isatty(process.stdout.fd),
          columns: process.stdout.columns,
          relaunch: relaunchOf(process.argv[1]),
          home: env.HOME,
          readStdin: process.stdin.isTTY ? undefined : () => text(process.stdin),
          env,
          envFile: envFilePath(config, env),
          sendWith: (log) => fetchThroughEnvProxy(process.env, log),
          signal: cancel.signal,
          replaced: new Map(),
          clock: systemClock,
          waitClock: monotonicClock,
          cwd: process.cwd(),
          log: write(process.stderr),
          ...(notReady && { failedBeforeCall: notReady }),
        };
        const { stdout, stderr, exitCode }: Ended = await caller.call(argv, host);
        stderr.forEach(write(process.stderr));
        if (stdout.length) await settled(process.stderr);
        stdout.forEach(write(process.stdout));
        process.exitCode = exitCode;
        await Promise.all([settled(process.stdout), settled(process.stderr)]);
        // What the call left running, a cancelled command or a dispose past its grace, must not keep the process alive.
        process.exit(exitCode);
      } finally {
        process.off("SIGINT", onSigint);
        process.off("SIGTERM", onSigterm);
      }
    },
  };
}

const relaunchOf = (entry: string | undefined): Relaunch | undefined =>
  entry === undefined
    ? undefined
    : { command: process.execPath, args: [...process.execArgv, entry] };

const FLUSH_GRACE_MS = 500;

function flushedWithin(
  stream: NodeJS.WriteStream,
  signal: AbortSignal,
): Promise<"flushed" | "late" | "signal"> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: () => void = () => undefined;
  return new Promise<"flushed" | "late" | "signal">((resolve) => {
    stream.write("", () => resolve("flushed"));
    timer = setTimeout(() => resolve("late"), FLUSH_GRACE_MS);
    onAbort = () => resolve("signal");
    signal.addEventListener("abort", onAbort, { once: true });
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  });
}

const IS_WINDOWS = process.platform === "win32";
const SYNC_WRITES = ["_write", "_writev"] as const;
const CLOSED_BY_READER: ReadonlySet<string> = new Set(IS_WINDOWS ? ["EPIPE", "EAGAIN"] : ["EPIPE"]);

interface BlockingHandle {
  setBlocking(blocking: boolean): number;
}

const isBlockingHandle = (handle: unknown): handle is BlockingHandle =>
  typeof handle === "object" &&
  handle !== null &&
  "setBlocking" in handle &&
  typeof handle.setBlocking === "function";

const guarded = new WeakSet<NodeJS.WriteStream>();

function guardOutput(stream: NodeJS.WriteStream): void {
  if (guarded.has(stream)) return;
  guarded.add(stream);
  if (IS_WINDOWS) writeAsynchronously(stream);
  stream.on("error", (error) => {
    if (!CLOSED_BY_READER.has(errnoOf(error) ?? "")) throw error;
  });
}

// Node writes to a stdout or stderr pipe synchronously on Windows (https://nodejs.org/api/process.html#a-note-on-process-io), so a full pipe blocks the flush grace; this restores the asynchronous writes of every other platform, see ADR 0020.
function writeAsynchronously(stream: NodeJS.WriteStream): void {
  if (!(stream instanceof Socket)) return;
  const handle: unknown = Reflect.get(stream, "_handle");
  const madeSync = SYNC_WRITES.every(
    (key) => Object.hasOwn(stream, key) && typeof Reflect.get(Socket.prototype, key) === "function",
  );
  if (!madeSync || !isBlockingHandle(handle) || handle.setBlocking(false) !== 0) return;
  for (const key of SYNC_WRITES) Reflect.deleteProperty(stream, key);
}

const READY_HINT = `Set ${READY_SOCKET_VARIABLE} to the absolute path of a Unix socket that is listening, or unset it.`;

async function signalReady(value: string, signal: AbortSignal): Promise<CliError | undefined> {
  const path = readySocketOf(value);
  if (path === undefined) {
    return frameworkError(
      "ENV_INVALID",
      `${READY_SOCKET_VARIABLE} is ${JSON.stringify(value)}, not an absolute path to a socket.`,
      { hint: READY_HINT },
    );
  }
  const failure = await sentReady(path, signal);
  return (
    failure &&
    frameworkError(
      "ENV_INVALID",
      `${READY_SOCKET_VARIABLE} names ${path}, which could not be reached: ${failure.message}`,
      { hint: READY_HINT, cause: failure },
    )
  );
}

function sentReady(path: string, signal: AbortSignal): Promise<Error | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<Error | undefined>((resolve, reject) => {
    let socket: Socket;
    const done = (failure: Error | undefined) => {
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(failure);
    };
    const onAbort = () => done(undefined);
    try {
      socket = createConnection({ path }, () => {
        socket.write(Buffer.of(READY_BYTE), (error) => done(error ?? undefined));
      });
    } catch (error) {
      if (error instanceof Error) resolve(error);
      else reject(error);
      return;
    }
    socket.once("error", done);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
