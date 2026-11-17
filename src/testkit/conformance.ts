import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const CALL_DEADLINE_MS = 10_000;
const KILL_GRACE_MS = 5_000;

const CHECKS = [
  "deadline",
  "stdout-json",
  "error-line",
  "no-ansi",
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

const CliSchema = z.object({
  errors: PublishedErrors,
  commands: z.array(
    z.object({
      command: z.string(),
      list: z.object({ limit: z.number() }).optional(),
      effect: z.enum(["read", "write", "destructive"]),
      errors: PublishedErrors.optional(),
      examples: z.array(z.object({ line: z.string(), argv: z.array(z.string()) })),
    }),
  ),
});

const ErrorLine = z.object({
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }),
});

interface Example {
  readonly argv: string[];
  readonly errors: PublishedErrors;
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
    const schemaCall = await call(spawner, ["--schema"]);
    const schema = schemaOf(schemaCall);
    const examples = examplesOf(schema);
    const calls = await Promise.all(examples.map((example) => call(spawner, example.argv)));
    const listCalls = await Promise.all(listLimitArgvs(schema).map((argv) => call(spawner, argv)));
    const guardCalls = await Promise.all(
      destructiveArgvs(schema).map((argv) => call(isolated, argv)),
    );
    const judged = [
      judgeDeadline(schemaCall),
      ...calls.map((c, i) => judge(c, examples[i]?.errors ?? {})),
      ...listCalls.map((c) => judgeListLimit(c, schema)),
      ...guardCalls.map(judgeDestructiveGuard),
    ];
    return {
      ran: CHECKS.filter((check) => judged.some((j) => j.ran.includes(check))),
      failures: judged.flatMap((j) => j.failures),
    };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

type CliSchema = z.infer<typeof CliSchema>;

function schemaOf(schemaCall: Call): CliSchema | undefined {
  if (schemaCall.kind === "killed" || schemaCall.exitCode !== 0) return undefined;
  const parsed = CliSchema.safeParse(parseJson(schemaCall.stdout));
  return parsed.success ? parsed.data : undefined;
}

function examplesOf(schema: CliSchema | undefined): Example[] {
  if (schema === undefined) return [];
  return schema.commands.flatMap((command) =>
    command.examples.map((example) => ({
      argv: command.effect === "read" ? example.argv : [...example.argv, "--dry-run"],
      errors: { ...schema.errors, ...command.errors },
    })),
  );
}

function listLimitArgvs(schema: CliSchema | undefined): string[][] {
  return (schema?.commands ?? []).flatMap((command) => {
    const example = command.examples[0];
    return command.list && example ? [[...example.argv, "--limit", "1"]] : [];
  });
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

function judgeListLimit(c: Call, schema: CliSchema | undefined): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  if (c.exitCode !== 0) return { ran: ["deadline"], failures: [] };
  const fail = (expected: string, actual: string): Failure => ({
    check: "list-limit",
    argv: c.argv,
    expected,
    actual,
  });
  const data = parseJson(c.stdout);
  const next = NextLine.safeParse(parseJson(c.stderr.trimEnd().split("\n").at(-1) ?? ""));
  const paths = (schema?.commands ?? []).map((command) => command.command.split(" "));
  const nextPath = next.success ? next.data.next.command.split(" ").slice(1) : [];
  const namesCommand = paths.some((path) => path.every((word, i) => nextPath[i] === word));
  return {
    ran: ["deadline", "list-limit"],
    failures: [
      ...(Array.isArray(data) && data.length <= 1
        ? []
        : [fail("at most one item with --limit 1", c.stdout)]),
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

function judge(c: Call, errors: PublishedErrors): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  const failures = [...(c.exitCode === 0 ? stdoutJson(c) : errorLine(c, errors)), ...noAnsi(c)].map(
    (f) => ({ ...f, argv: c.argv }),
  );
  return {
    ran: ["deadline", c.exitCode === 0 ? "stdout-json" : "error-line", "no-ansi"],
    failures,
  };
}

type Finding = Omit<Failure, "argv">;
type Exited = Extract<Call, { kind: "exited" }>;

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

function call(spawner: Spawner, argv: string[]): Promise<Call> {
  const [file = "", ...args] = spawner.command;
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args, ...argv], {
      cwd: spawner.cwd,
      env: spawner.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    let killed = false;
    let kill: NodeJS.Timeout | undefined;
    const signalGroup = (signal: NodeJS.Signals): void => {
      if (child.pid !== undefined) killGroup(child.pid, signal);
    };
    const deadline = setTimeout(() => {
      killed = true;
      signalGroup("SIGTERM");
      kill = setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
    }, CALL_DEADLINE_MS);
    child.on("error", (error) => {
      clearTimeout(deadline);
      reject(
        new Error(`Cannot run ${spawner.command.join(" ")}: ${error.message}`, { cause: error }),
      );
    });
    child.on("close", (code, signal) => {
      clearTimeout(deadline);
      clearTimeout(kill);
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
