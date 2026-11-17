import { type ChildProcessByStdio, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";

const CALL_DEADLINE_MS = 10_000;
const UNKNOWN_COMMAND = "agentcli-testkit-unknown-command";
const UNKNOWN_FLAG = "--agentcli-testkit-unknown-flag";
const USAGE_EXIT_CODE = 2;
const KILL_GRACE_MS = 5_000;

const CHECKS = [
  "deadline",
  "help",
  "stdout-json",
  "error-line",
  "internal-error",
  "undeclared-code",
  "no-ansi",
  "usage-exit",
  "stdin-closed",
  "pipe-closed",
  "list-limit",
  "destructive-guard",
] as const;
export type CheckId = (typeof CHECKS)[number];

export interface Failure {
  check: CheckId;
  argv: string[];
  expected: string;
  actual: string;
}

export interface ConformanceOptions {
  /** The argv prefix that starts the binary, used verbatim: a script path in it must be absolute. */
  readonly command: readonly string[];
  /** Added to the minimal environment every call gets. */
  readonly env?: Readonly<Record<string, string>>;
  /** Where every call runs. Default a fresh temporary folder. */
  readonly cwd?: string;
}

export interface Conformance {
  /** Each check that judged at least one call. */
  ran: CheckId[];
  failures: Failure[];
}

type Call =
  | { kind: "exited"; argv: string[]; exitCode: number; stdout: string; stderr: string }
  | { kind: "killed"; argv: string[] };

interface Spawner {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

const PublishedErrors = z.record(z.string(), z.object({ exitCode: z.number() }));
type PublishedErrors = z.infer<typeof PublishedErrors>;

const PublishedCommand = z.object({
  command: z.string(),
  errors: PublishedErrors.optional(),
  examples: z.array(z.object({ line: z.string(), argv: z.array(z.string()) })),
});

const CliSchema = z.object({
  errors: PublishedErrors,
  commands: z.array(
    z.union([
      PublishedCommand.extend({
        effect: z.literal("read"),
        list: z.object({ limit: z.number() }).optional(),
      }),
      PublishedCommand.extend({ effect: z.enum(["write", "destructive"]) }),
    ]),
  ),
});

const ErrorLine = z.object({
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }),
});

interface Example {
  readonly argv: string[];
  readonly errors: PublishedErrors;
  readonly read: boolean;
}

/** Spawns the binary and checks what it prints against the agentcli runtime contract. */
export async function checkConformance(options: ConformanceOptions): Promise<Conformance> {
  const home = await mkdtemp(join(tmpdir(), "agentcli-testkit-"));
  try {
    const isolated: Spawner = {
      command: options.command,
      env: {
        ...(process.env.PATH !== undefined && { PATH: process.env.PATH }),
        HOME: home,
        XDG_CONFIG_HOME: home,
      },
      cwd: home,
    };
    const spawner: Spawner = {
      ...isolated,
      env: { ...isolated.env, ...options.env },
      cwd: options.cwd ?? home,
    };
    const [schemaCall, helpCall, ...usageCalls] = await Promise.all([
      call(spawner, ["--schema"]),
      call(spawner, ["--help"]),
      call(spawner, [UNKNOWN_COMMAND]),
      call(spawner, [UNKNOWN_FLAG]),
    ]);
    const schema = schemaOf(schemaCall);
    const generic = [
      judgeOwn("help", helpCall, help, schema !== undefined),
      ...usageCalls.map((c) => judgeOwn("usage-exit", c, usageExit, schema !== undefined)),
    ];
    if (schema === undefined) return summarize(generic);
    const examples = examplesOf(schema);
    const [calls, stdinCalls] = await Promise.all([
      Promise.all(examples.map((example) => call(spawner, example.argv))),
      Promise.all(examples.map((example) => call(spawner, example.argv, { stdin: "open" }))),
    ]);
    const pipeClosed = await Promise.all(
      calls.map((c, i) => (examples[i]?.read ? checkPipeClosed(spawner, c) : [])),
    );
    const lists = listLimitCalls(schema);
    const listCalls = await Promise.all(lists.map((list) => call(spawner, list.argv)));
    const guardCalls = await Promise.all(
      destructiveArgvs(schema).map((argv) => call(isolated, argv)),
    );
    return summarize([
      judgeDeadline(schemaCall),
      ...generic,
      ...calls.map((c, i) => judge(c, examples[i]?.errors ?? {})),
      ...stdinCalls.map(judgeStdinClosed),
      ...pipeClosed.flat(),
      ...listCalls.map((c, i) => judgeListLimit(c, schema, lists[i]?.errors ?? {})),
      ...guardCalls.map(judgeDestructiveGuard),
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function summarize(judged: Judged[]): Conformance {
  return {
    ran: CHECKS.filter((check) => judged.some((j) => j.ran.includes(check))),
    failures: judged.flatMap((j) => j.failures),
  };
}

type CliSchema = z.infer<typeof CliSchema>;

/** `undefined` when the binary's `--schema` is not agentcli-shaped. */
function schemaOf(schemaCall: Call): CliSchema | undefined {
  if (schemaCall.kind === "killed" || schemaCall.exitCode !== 0) return undefined;
  const parsed = CliSchema.safeParse(parseJson(schemaCall.stdout));
  return parsed.success ? parsed.data : undefined;
}

function examplesOf(schema: CliSchema): Example[] {
  return schema.commands.flatMap((command) =>
    command.examples.map((example) => ({
      argv: byEffect(command, example.argv),
      errors: { ...schema.errors, ...command.errors },
      read: command.effect === "read",
    })),
  );
}

function listLimitCalls(schema: CliSchema): Omit<Example, "read">[] {
  return schema.commands.flatMap((command) => {
    const example = command.examples[0];
    if (command.effect !== "read" || !command.list || !example) return [];
    return [
      {
        argv: [...example.argv, "--limit", "1"],
        errors: { ...schema.errors, ...command.errors },
      },
    ];
  });
}

function byEffect(command: CliSchema["commands"][number], argv: string[]): string[] {
  return command.effect === "read" ? argv : [...argv, "--dry-run"];
}

function destructiveArgvs(schema: CliSchema | undefined): string[][] {
  return (schema?.commands ?? [])
    .filter((command) => command.effect === "destructive")
    .flatMap((command) => command.examples.map((example) => example.argv));
}

function judgeDestructiveGuard(c: Call): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  const lastLine = c.stderr.trimEnd().split("\n").at(-1) ?? "";
  const line = ErrorLine.safeParse(parseJson(lastLine));
  const guarded =
    c.exitCode === 2 && line.success && line.data.error.code === "CONFIRMATION_REQUIRED";
  return {
    ran: ["deadline", "destructive-guard"],
    failures: guarded
      ? []
      : [
          {
            check: "destructive-guard",
            argv: c.argv,
            expected: "exit code 2 with CONFIRMATION_REQUIRED",
            actual: `exit code ${c.exitCode}: ${lastLine || c.stdout}`,
          },
        ],
  };
}

const NextLine = z.object({ next: z.object({ command: z.string() }) });

function judgeListLimit(c: Call, schema: CliSchema, errors: PublishedErrors): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  if (c.exitCode !== 0) {
    return {
      ran: ["deadline", "list-limit"],
      failures: [...errorLine(c, errors), ...internalError(c)].map((f) => ({
        ...f,
        check: "list-limit",
        argv: c.argv,
      })),
    };
  }
  const fail = (expected: string, actual: string): Failure => ({
    check: "list-limit",
    argv: c.argv,
    expected,
    actual,
  });
  const data = parseJson(c.stdout);
  const lastLine = c.stderr.trimEnd().split("\n").at(-1) ?? "";
  const lastJson = parseJson(lastLine);
  const hasNext = typeof lastJson === "object" && lastJson !== null && "next" in lastJson;
  const next = NextLine.safeParse(lastJson);
  const paths = schema.commands.map((command) => command.command.split(" "));
  const nextPath = next.success ? next.data.next.command.split(" ").slice(1) : [];
  const namesCommand = paths.some((path) => path.every((word, i) => nextPath[i] === word));
  return {
    ran: ["deadline", "list-limit"],
    failures: [
      ...(Array.isArray(data) && data.length <= 1
        ? []
        : [fail("at most one item with --limit 1", c.stdout)]),
      ...(hasNext && !next.success
        ? [fail("a Next Line whose next.command is a string", lastLine)]
        : []),
      ...(!next.success || namesCommand
        ? []
        : [fail("next.command names a command in --schema", next.data.next.command)]),
    ],
  };
}

interface Judged {
  ran: CheckId[];
  failures: Failure[];
}

function judgeDeadline(c: Call): Judged {
  if (c.kind === "exited") return { ran: ["deadline"], failures: [] };
  return {
    ran: ["deadline"],
    failures: [
      {
        check: "deadline",
        argv: c.argv,
        expected: `exits within ${CALL_DEADLINE_MS} ms`,
        actual: "still running; killed",
      },
    ],
  };
}

function judgeStdinClosed(c: Call): Judged {
  if (c.kind === "exited") return { ran: ["stdin-closed"], failures: [] };
  return {
    ran: ["stdin-closed"],
    failures: [
      {
        check: "stdin-closed",
        argv: c.argv,
        expected: `exits within ${CALL_DEADLINE_MS} ms with stdin an open pipe nobody writes`,
        actual: "waited on stdin; killed",
      },
    ],
  };
}

function judge(c: Call, errors: PublishedErrors): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  const failed = c.exitCode !== 0;
  const failures = [
    ...(failed
      ? [...errorLine(c, errors), ...internalError(c), ...undeclaredCode(c, errors)]
      : stdoutJson(c)),
    ...noAnsi(c),
  ].map((f) => ({ ...f, argv: c.argv }));
  return {
    ran: [
      "deadline",
      ...(failed
        ? (["error-line", "internal-error", "undeclared-code"] as const)
        : ["stdout-json" as const]),
      "no-ansi",
    ],
    failures,
  };
}

type Finding = Omit<Failure, "argv">;
type Exited = Extract<Call, { kind: "exited" }>;
type ClosedPipe = "stdout" | "stderr";

interface Conditions {
  readonly stdin?: "open";
  readonly closed?: ClosedPipe;
}

const STACK_FRAME = /^\s+at /m;

function checkPipeClosed(spawner: Spawner, open: Call): Promise<Judged[]> {
  if (open.kind === "killed") return Promise.resolve([]);
  return Promise.all(
    (["stdout", "stderr"] as const).map(async (pipe) =>
      judgePipeClosed(await call(spawner, open.argv, { closed: pipe }), pipe, open.exitCode),
    ),
  );
}

function judgePipeClosed(c: Call, pipe: ClosedPipe, openExitCode: number): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  const fail = (expected: string, actual: string): Failure => ({
    check: "pipe-closed",
    argv: c.argv,
    expected: `with ${pipe} closed, ${expected}`,
    actual,
  });
  return {
    ran: ["deadline", "pipe-closed"],
    failures: [
      ...(pipe === "stdout" && STACK_FRAME.test(c.stderr)
        ? [fail("no stack on stderr", c.stderr)]
        : []),
      ...(c.exitCode === openExitCode
        ? []
        : [fail(`exit code ${openExitCode}, as with both pipes open`, `exit code ${c.exitCode}`)]),
    ],
  };
}

/** A killed call fails `deadline`, or the check itself when `deadline` does not run. */
function judgeOwn(
  check: CheckId,
  c: Call,
  findings: (c: Exited) => Finding[],
  withDeadline: boolean,
): Judged {
  if (c.kind === "killed") {
    const judged = judgeDeadline(c);
    if (withDeadline) return judged;
    return { ran: [check], failures: judged.failures.map((f) => ({ ...f, check })) };
  }
  return { ran: [check], failures: findings(c).map((f) => ({ ...f, argv: c.argv })) };
}

function usageExit(c: Exited): Finding[] {
  if (c.exitCode === USAGE_EXIT_CODE) return [];
  return [
    {
      check: "usage-exit",
      expected: `exit code ${USAGE_EXIT_CODE}`,
      actual: `exit code ${c.exitCode}`,
    },
  ];
}

function help(c: Exited): Finding[] {
  if (c.exitCode === 0 && c.stdout.trim() !== "") return [];
  return [
    {
      check: "help",
      expected: "exit code 0 and text on stdout",
      actual: `exit code ${c.exitCode}, stdout ${JSON.stringify(c.stdout)}`,
    },
  ];
}

function stdoutJson(c: Exited): Finding[] {
  if (parseJson(c.stdout) !== undefined) return [];
  return [{ check: "stdout-json", expected: "exactly one JSON value on stdout", actual: c.stdout }];
}

function errorLine(c: Exited, errors: PublishedErrors): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "error-line",
    expected,
    actual,
  });
  const lastLine = c.stderr.trimEnd().split("\n").at(-1) ?? "";
  const line = ErrorLine.safeParse(parseJson(lastLine));
  const exitCode = line.success ? errors[line.data.error.code]?.exitCode : undefined;
  return [
    ...(c.stdout === "" ? [] : [fail("nothing on stdout after a failure", c.stdout)]),
    ...(line.success ? [] : [fail("an Error Line as the last line of stderr", lastLine)]),
    ...(exitCode === undefined || exitCode === c.exitCode
      ? []
      : [fail(`exit code ${exitCode}, the Exit Class of its code`, `exit code ${c.exitCode}`)]),
  ];
}

const FAILURE_CLASS_CODES = new Set(["INTERNAL", "OUTPUT_INVALID", "UNSAFE_METHOD_IN_PLAN"]);

function internalError(c: Exited): Finding[] {
  const code = errorCode(c);
  if (code === undefined || !FAILURE_CLASS_CODES.has(code)) return [];
  return [{ check: "internal-error", expected: "no framework failure-class code", actual: code }];
}

function undeclaredCode(c: Exited, errors: PublishedErrors): Finding[] {
  const code = errorCode(c);
  if (code === undefined || Object.hasOwn(errors, code)) return [];
  return [
    {
      check: "undeclared-code",
      expected: "a code in the command's errors or the framework's codes in --schema",
      actual: code,
    },
  ];
}

function errorCode(c: Exited): string | undefined {
  const lastLine = c.stderr.trimEnd().split("\n").at(-1) ?? "";
  const line = ErrorLine.safeParse(parseJson(lastLine));
  return line.success ? line.data.error.code : undefined;
}

const ANSI_ESCAPE = "\u001b";

function noAnsi(c: Exited): Finding[] {
  const line = `${c.stdout}\n${c.stderr}`.split("\n").find((l) => l.includes(ANSI_ESCAPE));
  if (line === undefined) return [];
  return [
    { check: "no-ansi", expected: "no ANSI escape when piped", actual: JSON.stringify(line) },
  ];
}

/** `undefined` when the text is not exactly one JSON value. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function call(spawner: Spawner, argv: string[], conditions: Conditions = {}): Promise<Call> {
  const [file = "", ...args] = spawner.command;
  return new Promise((resolve, reject) => {
    // Node's spawn overloads cannot narrow a stdin chosen at runtime; stdout and stderr are pipes.
    const child = spawn(file, [...args, ...argv], {
      cwd: spawner.cwd,
      env: spawner.env,
      detached: true,
      stdio: [conditions.stdin === "open" ? "pipe" : "ignore", "pipe", "pipe"],
    }) as ChildProcessByStdio<Writable | null, Readable, Readable>;
    if (conditions.closed !== undefined) child[conditions.closed].destroy();
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    let killed = false;
    const signalGroup = (signal: NodeJS.Signals): void => {
      if (child.pid !== undefined) killGroup(child.pid, signal);
    };
    const deadline = setTimeout(() => {
      killed = true;
      signalGroup("SIGTERM");
      setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
    }, CALL_DEADLINE_MS);
    child.on("error", (error) => {
      clearTimeout(deadline);
      reject(
        new Error(`Cannot run ${spawner.command.join(" ")}: ${error.message}`, { cause: error }),
      );
    });
    child.on("close", (code, signal) => {
      clearTimeout(deadline);
      child.stdin?.destroy();
      if (killed) return resolve({ kind: "killed", argv });
      resolve({
        kind: "exited",
        argv,
        exitCode: code ?? 128 + signalNumber(signal),
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

const signalNumber = (signal: NodeJS.Signals | null): number =>
  signal === null ? 0 : constants.signals[signal];

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // The group has already exited.
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
}
