import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CALL_DEADLINE_MS, type Call, call, type Exited, type Spawner } from "./call.ts";
import {
  type CliSchema,
  cliSchemaOf,
  type PublishedCommand,
  type PublishedErrors,
  parseJson,
} from "./schema.ts";

const CHECKS = ["deadline", "help", "stdout-json", "error-line", "no-ansi"] as const;
export type CheckId = (typeof CHECKS)[number];

export interface Failure {
  readonly check: CheckId;
  readonly argv: readonly string[];
  readonly expected: string;
  readonly actual: string;
}

export interface ConformanceOptions {
  /** The argv prefix that starts the binary, used verbatim: a script path in it must be absolute. */
  readonly command: readonly string[];
  /** Added to the minimal environment every call gets. */
  readonly env?: Readonly<Record<string, string>>;
  /** Where every call runs. Default a fresh temporary folder. */
  readonly cwd?: string;
  /** Command paths, as `--schema` names them, that get no call. */
  readonly skip?: readonly string[];
}

export interface Conformance {
  /** Each check that judged at least one call. */
  readonly ran: readonly CheckId[];
  readonly failures: readonly Failure[];
}

interface Judged {
  readonly ran: readonly CheckId[];
  readonly failures: readonly Failure[];
}

type Finding = Omit<Failure, "argv">;

/** Spawns the binary for each call and judges what it does against the agentcli Contract. */
export async function checkConformance(options: ConformanceOptions): Promise<Conformance> {
  if (process.platform === "win32") {
    throw new Error(
      `checkConformance needs POSIX process groups and signals, which ${process.platform} lacks.`,
    );
  }
  const home = await mkdtemp(join(tmpdir(), "agentcli-testkit-"));
  try {
    const spawner: Spawner = {
      command: options.command,
      env: {
        ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
        HOME: home,
        XDG_CONFIG_HOME: home,
        ...options.env,
      },
      cwd: options.cwd ?? home,
    };
    const schemaCall = await call(spawner, ["--schema"]);
    const schema =
      schemaCall.kind === "exited" && schemaCall.exitCode === 0
        ? cliSchemaOf(schemaCall.stdout)
        : undefined;
    const skip = new Set(options.skip);
    const unknown = [...skip].filter((path) => !schema?.commands.some((c) => c.command === path));
    if (unknown.length > 0) {
      throw new Error(
        unknown
          .map((path) => `skip names "${path}", which is not a command in --schema.`)
          .join(" "),
      );
    }
    if (schema === undefined) {
      return summarize([judgeOwn("help", await call(spawner, ["--help"]), help)]);
    }
    const [helpCall, ...judged] = await Promise.all([
      call(spawner, ["--help"]),
      ...examplesOf(schema, skip).map(async (example) =>
        judgeExample(await call(spawner, example.argv), example.errors),
      ),
    ]);
    return summarize([
      judgeDeadline(schemaCall),
      judgeDeadline(helpCall),
      ...(helpCall.kind === "exited" ? [judgeOwn("help", helpCall, help)] : []),
      ...judged,
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function summarize(judged: readonly Judged[]): Conformance {
  return {
    ran: CHECKS.filter((check) => judged.some((j) => j.ran.includes(check))),
    failures: judged.flatMap((j) => j.failures),
  };
}

interface Example {
  readonly argv: readonly string[];
  readonly errors: PublishedErrors;
}

function examplesOf(schema: CliSchema, skip: ReadonlySet<string>): Example[] {
  return schema.commands
    .filter((command) => !skip.has(command.command))
    .flatMap((command) =>
      argvsOrBareCall(command).map((argv) => ({
        argv: command.effect === "read" ? argv : [...argv, "--dry-run"],
        errors: { ...schema.errors, ...command.errors },
      })),
    );
}

function argvsOrBareCall(command: PublishedCommand): readonly (readonly string[])[] {
  const examples = command.examples ?? [];
  return examples.length > 0
    ? examples.map((example) => example.argv)
    : [command.command.split(" ")];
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

function judgeOwn(check: CheckId, c: Call, findings: (c: Exited) => Finding[]): Judged {
  if (c.kind === "killed") {
    return {
      ran: [check],
      failures: judgeDeadline(c).failures.map((f) => ({ ...f, check })),
    };
  }
  return { ran: [check], failures: findings(c).map((f) => ({ ...f, argv: c.argv })) };
}

function judgeExample(c: Call, errors: PublishedErrors): Judged {
  if (c.kind === "killed") return judgeDeadline(c);
  const failed = c.exitCode !== 0;
  return {
    ran: ["deadline", failed ? "error-line" : "stdout-json", "no-ansi"],
    failures: [...(failed ? errorLine(c, errors) : stdoutJson(c)), ...noAnsi(c)].map((f) => ({
      ...f,
      argv: c.argv,
    })),
  };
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

const ErrorLine = z.object({
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }),
});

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
