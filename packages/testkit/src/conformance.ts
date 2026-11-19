import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  CALL_DEADLINE_MS,
  type Call,
  call,
  type Exited,
  OUTPUT_LIMIT_BYTES,
  type Spawner,
  type Stream,
} from "./call.ts";
import { shellWords } from "./shell-words.ts";

const CHECKS = [
  "deadline",
  "output-limit",
  "schema",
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
  readonly check: CheckId;
  readonly argv: readonly string[];
  readonly expected: string;
  readonly actual: string;
}

export interface ConformanceOptions {
  /** The argv prefix that starts the binary, used verbatim: a script path in it must be absolute. */
  readonly command: readonly string[];
  /** Added to the minimal environment of every call but `destructive-guard`'s call without `--dry-run`, which keeps only its `PATH`. */
  readonly env?: Readonly<Record<string, string>>;
  /** Where every call but `destructive-guard`'s call without `--dry-run` runs, which always runs in the temporary folder. Default that folder. */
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

const MAX_PARALLEL_CALLS = availableParallelism();
const UNKNOWN_COMMAND = "agentcli-testkit-unknown-command";
const UNKNOWN_FLAG = "--agentcli-testkit-unknown-flag";
const USAGE_EXIT_CODE = 2;
const LIST_LIMIT = ["--limit", "1"];
const DRY_RUN = "--dry-run";
const CONFIRM = "--confirm";
const CONFIRMATION_REQUIRED = "CONFIRMATION_REQUIRED";
const STACK_FRAME = /^\s+at \S/m;
const FAILURE_CLASS_CODES: ReadonlySet<string> = new Set([
  "INTERNAL",
  "OUTPUT_INVALID",
  "UNSAFE_METHOD_IN_PLAN",
]);

const PublishedErrors = z.record(z.string(), z.object({ exitCode: z.number() }));
type PublishedErrors = z.infer<typeof PublishedErrors>;

const PublishedCommand = z.object({
  command: z.string(),
  effect: z.enum(["read", "write", "destructive"]),
  list: z.object({ limit: z.number() }).optional(),
  target: z.string().optional(),
  errors: PublishedErrors.optional(),
  examples: z.array(z.object({ line: z.string(), argv: z.array(z.string()) })).optional(),
});
type PublishedCommand = z.infer<typeof PublishedCommand>;

const CliSchema = z.object({
  globalFlags: z.record(z.string(), z.unknown()).optional(),
  errors: PublishedErrors,
  commands: z.array(PublishedCommand),
});
type CliSchema = z.infer<typeof CliSchema>;

const ErrorLine = z.strictObject({
  error: z.strictObject({
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
    details: z.unknown().optional(),
    retryable: z.boolean(),
  }),
});

/** Spawns the binary for each call and judges what it does against the agentcli Contract. */
export async function checkConformance(options: ConformanceOptions): Promise<Conformance> {
  if (process.platform === "win32") {
    throw new Error(
      `checkConformance needs POSIX process groups and signals, which ${process.platform} lacks.`,
    );
  }
  const home = await mkdtemp(join(tmpdir(), "agentcli-testkit-"));
  try {
    const minimal = { HOME: home, XDG_CONFIG_HOME: home };
    const spawner: Spawner = {
      command: options.command,
      env: {
        ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
        ...minimal,
        ...options.env,
      },
      cwd: options.cwd ?? home,
    };
    const path = spawner.env.PATH;
    const isolated: Spawner = {
      command: options.command,
      env: { ...(path === undefined ? {} : { PATH: path }), ...minimal },
      cwd: home,
    };
    const schemaCall = await call(spawner, ["--schema"]);
    const schema =
      schemaCall.kind === "exited" && schemaCall.exitCode === 0
        ? cliSchemaOf(schemaCall.stdout)
        : undefined;
    const skip = new Set(options.skip);
    if (schemaCall.kind === "exited") rejectUnknownSkips(skip, schema);
    if (schema === undefined) {
      const [helpCall, ...usageCalls] = await settleAll(
        [["--help"], ...usageArgvs(new Set())].map((argv) => () => call(spawner, argv)),
        MAX_PARALLEL_CALLS,
      );
      return summarize([
        ...(schemaCall.kind === "exited" ? [] : [judgeLimits(schemaCall)]),
        ...(helpCall ? [judgeOwn("help", helpCall, help)] : []),
        ...usageCalls.map((c) => judgeOwn("usage-exit", c, usageExit)),
      ]);
    }
    const { examples, problems } = examplesOf(schema, skip);
    const judged = await settleAll(
      [
        async () => judgeWithLimits("help", await call(spawner, ["--help"]), help),
        ...usageArgvs(namesIn(schema)).map(
          (argv) => async () => judgeWithLimits("usage-exit", await call(spawner, argv), usageExit),
        ),
        ...examples.map((example) => async () => {
          const c = await call(spawner, example.argv);
          return [
            judgeExample(c, example.errors),
            ...(example.command.effect === "destructive" && c.kind === "exited"
              ? [judgeOwn("destructive-guard", c, dryRunLine(schema, example.command))]
              : []),
            ...(example.read && c.kind === "exited" ? await pipesClosed(spawner, c) : []),
          ];
        }),
        ...examples
          .filter((example) => example.pagesWithLimit)
          .map(
            (example) => async () =>
              judgeWithLimits(
                "list-limit",
                await call(spawner, withFlags(example.command, example.authored, LIST_LIMIT)),
                listLimit(schema, example.errors),
              ),
          ),
        ...examples.flatMap(({ unconfirmed }) =>
          unconfirmed === undefined
            ? []
            : [
                async () =>
                  judgeWithLimits("destructive-guard", await call(isolated, unconfirmed), guarded),
              ],
        ),
        ...examples.map((example) => async () => [
          judgeStdinClosed(await call(spawner, example.argv, "stdin-open")),
        ]),
      ],
      MAX_PARALLEL_CALLS,
    );
    return summarize([judgeLimits(schemaCall), ...problems, ...judged.flat()]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function rejectUnknownSkips(skip: ReadonlySet<string>, schema: CliSchema | undefined): void {
  const unknown = [...skip].filter((path) => !schema?.commands.some((c) => c.command === path));
  if (unknown.length > 0) {
    throw new Error(
      unknown.map((path) => `skip names "${path}", which is not a command in --schema.`).join(" "),
    );
  }
}

async function settleAll<T>(tasks: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: PromiseSettledResult<T>[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < tasks.length; index = next++) {
      const task = tasks[index];
      if (task) {
        [results[index]] = await Promise.allSettled([task()]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
  return results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}

function namesIn(schema: CliSchema): Set<string> {
  return new Set([
    ...Object.keys(schema.globalFlags ?? {}),
    ...schema.commands.map((c) => c.command.split(" ")[0] ?? ""),
  ]);
}

function usageArgvs(taken: ReadonlySet<string>): string[][] {
  const unused = (name: string): string => {
    let candidate = name;
    for (let n = 2; taken.has(candidate); n++) candidate = `${name}-${n}`;
    return candidate;
  };
  return [[unused(UNKNOWN_COMMAND)], [unused(UNKNOWN_FLAG)]];
}

function judgeWithLimits(check: CheckId, c: Call, findings: (c: Exited) => Finding[]): Judged[] {
  return [judgeLimits(c), ...(c.kind === "exited" ? [judgeOwn(check, c, findings)] : [])];
}

function summarize(judged: readonly Judged[]): Conformance {
  return {
    ran: CHECKS.filter((check) => judged.some((j) => j.ran.includes(check))),
    failures: distinct(judged.flatMap((j) => j.failures)),
  };
}

function distinct(failures: readonly Failure[]): Failure[] {
  const seen = new Set<string>();
  return failures.filter((failure) => {
    const key = JSON.stringify(failure);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function cliSchemaOf(text: string): CliSchema | undefined {
  const parsed = CliSchema.safeParse(parseJson(text));
  return parsed.success ? parsed.data : undefined;
}

interface Example {
  readonly command: PublishedCommand;
  readonly argv: readonly string[];
  readonly authored: readonly string[];
  readonly errors: PublishedErrors;
  readonly read: boolean;
  readonly pagesWithLimit: boolean;
  readonly unconfirmed: readonly string[] | undefined;
}

function examplesOf(
  schema: CliSchema,
  skip: ReadonlySet<string>,
): { examples: Example[]; problems: Judged[] } {
  const authored = schema.commands
    .filter((command) => !skip.has(command.command))
    .flatMap((command) =>
      argvsOrBareCall(command).map(({ argv, line }) => ({
        command,
        argv,
        line,
        runs: commandRunBy(schema, argv),
      })),
    );
  const confirming = (a: (typeof authored)[number]): boolean =>
    a.command.effect === "destructive" && carriesConfirm(a.argv);
  const runnable = authored.filter((a) => a.runs === a.command.command && !confirming(a));
  return {
    examples: runnable.map(({ command, argv }, index) => {
      const read = command.effect === "read";
      const first = runnable.findIndex((a) => a.command === command) === index;
      return {
        command,
        argv: read ? argv : withFlags(command, argv, [DRY_RUN]),
        authored: argv,
        errors: { ...schema.errors, ...command.errors },
        read,
        pagesWithLimit: read && first && command.list !== undefined,
        unconfirmed: command.effect === "destructive" ? argv : undefined,
      };
    }),
    problems: [
      {
        ran: ["schema"],
        failures: authored
          .filter((a) => a.runs !== a.command.command)
          .map(({ command, argv, line, runs }) => ({
            check: "schema",
            argv,
            expected: `an example of ${command.command} whose argv runs ${command.command}`,
            actual: `${line}, whose argv runs ${runs ?? "no command"}`,
          })),
      },
      ...authored
        .filter((a) => a.runs === a.command.command && confirming(a))
        .map(
          ({ argv, line }): Judged => ({
            ran: ["destructive-guard"],
            failures: [
              {
                check: "destructive-guard",
                argv,
                expected: `a destructive example without ${CONFIRM}`,
                actual: line,
              },
            ],
          }),
        ),
    ],
  };
}

const END_OF_FLAGS = "--";

const flagWords = (argv: readonly string[]): readonly string[] => {
  const end = argv.indexOf(END_OF_FLAGS);
  return end === -1 ? argv : argv.slice(0, end);
};

const carriesConfirm = (argv: readonly string[]): boolean =>
  flagWords(argv).some((word) => word === CONFIRM || word.startsWith(`${CONFIRM}=`));

const confirmsWithValue = (argv: readonly string[]): boolean => {
  const words = flagWords(argv);
  return words.some(
    (word, i) =>
      (word === CONFIRM && i + 1 < words.length) ||
      (word.startsWith(`${CONFIRM}=`) && word.length > CONFIRM.length + 1),
  );
};

const withFlags = (
  command: PublishedCommand,
  argv: readonly string[],
  flags: readonly string[],
): string[] => {
  const depth = command.command.split(" ").length;
  return [...argv.slice(0, depth), ...flags, ...argv.slice(depth)];
};

function commandRunBy(schema: CliSchema, argv: readonly string[]): string | undefined {
  return schema.commands
    .map((command) => command.command.split(" "))
    .filter((path) => path.every((word, i) => argv[i] === word))
    .reduce<string[] | undefined>(
      (longest, path) => (path.length > (longest?.length ?? 0) ? path : longest),
      undefined,
    )
    ?.join(" ");
}

function argvsOrBareCall(command: PublishedCommand): { argv: string[]; line: string }[] {
  const examples = command.examples ?? [];
  return examples.length > 0
    ? examples
    : [{ argv: command.command.split(" "), line: command.command }];
}

function judgeLimits(c: Call): Judged {
  const ran: CheckId[] = ["deadline", "output-limit"];
  switch (c.kind) {
    case "exited":
      return { ran, failures: [] };
    case "killed":
      return { ran, failures: [{ check: "deadline", argv: c.argv, ...killed() }] };
    case "overflowed":
      return {
        ran,
        failures: [
          {
            check: "output-limit",
            argv: c.argv,
            expected: `at most ${OUTPUT_LIMIT_BYTES} bytes on ${c.stream}`,
            actual: `more than ${OUTPUT_LIMIT_BYTES} bytes on ${c.stream}; killed`,
          },
        ],
      };
  }
}

const killed = (): Omit<Finding, "check"> => ({
  expected: `exits within ${CALL_DEADLINE_MS} ms`,
  actual: "still running; killed",
});

function judgeOwn(check: CheckId, c: Call, findings: (c: Exited) => Finding[]): Judged {
  switch (c.kind) {
    case "exited":
      return { ran: [check], failures: findings(c).map((f) => ({ ...f, argv: c.argv })) };
    case "killed":
      return { ran: [check], failures: [{ check, argv: c.argv, ...killed() }] };
    case "overflowed":
      return { ran: ["output-limit"], failures: judgeLimits(c).failures };
  }
}

function judgeExample(c: Call, errors: PublishedErrors): Judged {
  if (c.kind !== "exited") return judgeLimits(c);
  if (c.exitCode === 0) {
    return {
      ran: ["deadline", "output-limit", "stdout-json", "no-ansi"],
      failures: [...stdoutJson(c), ...noAnsi(c)].map((f) => ({ ...f, argv: c.argv })),
    };
  }
  const code = errorCodeOf(c);
  return {
    ran: ["deadline", "output-limit", "error-line", "internal-error", "undeclared-code", "no-ansi"],
    failures: [
      ...errorLine(c, code, errors),
      ...internalError(code),
      ...undeclaredCode(code, errors),
      ...noAnsi(c),
    ].map((f) => ({ ...f, argv: c.argv })),
  };
}

function judgeStdinClosed(c: Call): Judged {
  switch (c.kind) {
    case "exited":
      return { ran: ["stdin-closed"], failures: [] };
    case "killed":
      return {
        ran: ["stdin-closed"],
        failures: [
          {
            check: "stdin-closed",
            argv: c.argv,
            expected: `exits within ${CALL_DEADLINE_MS} ms with stdin an open pipe nobody writes`,
            actual: killed().actual,
          },
        ],
      };
    case "overflowed":
      return judgeLimits(c);
  }
}

async function pipesClosed(spawner: Spawner, open: Exited): Promise<Judged[]> {
  const judged: Judged[] = [];
  for (const stream of ["stdout", "stderr"] as const) {
    judged.push(judgePipeClosed(await call(spawner, open.argv, `${stream}-closed`), stream, open));
  }
  return judged;
}

function judgePipeClosed(c: Call, stream: Stream, open: Exited): Judged {
  if (c.kind !== "exited") return judgeLimits(c);
  const fail = (expected: string, actual: string): Failure => ({
    check: "pipe-closed",
    argv: c.argv,
    expected: `with ${stream} closed, ${expected}`,
    actual,
  });
  return {
    ran: ["pipe-closed"],
    failures: [
      ...(STACK_FRAME.test(c.stderr) ? [fail("no stack on stderr", c.stderr)] : []),
      ...(c.exitCode === open.exitCode
        ? []
        : [fail(`exit code ${open.exitCode}, as with both pipes open`, `exit code ${c.exitCode}`)]),
    ],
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

const listLimit =
  (schema: CliSchema, errors: PublishedErrors) =>
  (c: Exited): Finding[] => {
    if (c.exitCode !== 0) {
      const code = errorCodeOf(c);
      return [
        ...errorLine(c, code, errors),
        ...internalError(code),
        ...undeclaredCode(code, errors),
      ].map((f) => ({ ...f, check: "list-limit" }));
    }
    return firstPage(schema, c);
  };

const NextLine = z.object({ next: z.object({ command: z.string() }) });

function firstPage(schema: CliSchema, c: Exited): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "list-limit",
    expected,
    actual,
  });
  const items = parseJson(c.stdout);
  const last = lastJson(c.stderr);
  const next = NextLine.safeParse(last);
  const command = next.success ? next.data.next.command : undefined;
  return [
    ...(Array.isArray(items) && items.length <= 1
      ? []
      : [fail("at most one item with --limit 1", c.stdout)]),
    ...(hasKey(last, "next") && !next.success
      ? [fail("a Next Line whose next.command is a string", lastLine(c.stderr))]
      : []),
    ...(command === undefined || commandRunBy(schema, afterCliName(command)) !== undefined
      ? []
      : [fail("a next.command whose words after the CLI name run a command in --schema", command)]),
  ];
}

const DryRunLine = z.object({ dryRun: z.object({ command: z.string() }) });

const dryRunLine =
  (schema: CliSchema, command: PublishedCommand) =>
  (c: Exited): Finding[] => {
    const fail = (expected: string, actual: string): Finding => ({
      check: "destructive-guard",
      expected,
      actual,
    });
    const last = lastJson(c.stderr);
    const line = DryRunLine.safeParse(last);
    if (!line.success) {
      return hasKey(last, "dryRun")
        ? [fail("a dryRun line whose dryRun.command is a string", lastLine(c.stderr))]
        : [];
    }
    const confirmed = line.data.dryRun.command;
    const words = afterCliName(confirmed);
    const confirm = command.target === undefined ? CONFIRM : `${CONFIRM} <${command.target}>`;
    return [
      ...(commandRunBy(schema, words) === command.command
        ? []
        : [
            fail(
              `a dryRun.command whose words after the CLI name run ${command.command}`,
              confirmed,
            ),
          ]),
      ...(confirmsWithValue(words)
        ? []
        : [fail(`a dryRun.command carrying ${confirm}`, confirmed)]),
    ];
  };

const afterCliName = (line: string): string[] => shellWords(line)?.slice(1) ?? [];

const hasKey = (value: unknown, key: string): boolean =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key);

function guarded(c: Exited): Finding[] {
  if (c.exitCode === USAGE_EXIT_CODE && errorCodeOf(c) === CONFIRMATION_REQUIRED) return [];
  return [
    {
      check: "destructive-guard",
      expected: `exit code ${USAGE_EXIT_CODE} with ${CONFIRMATION_REQUIRED}`,
      actual: `exit code ${c.exitCode}: ${lastLine(c.stderr) || c.stdout}`,
    },
  ];
}

function stdoutJson(c: Exited): Finding[] {
  if (parseJson(c.stdout) !== undefined) return [];
  return [{ check: "stdout-json", expected: "exactly one JSON value on stdout", actual: c.stdout }];
}

const LINE_END = /\r?\n$/;
const CR = "\r";

function lastLine(text: string): string {
  return text.replace(LINE_END, "").split("\n").at(-1) ?? "";
}

function lastJson(stderr: string): unknown {
  const last = lastLine(stderr);
  return last.includes(CR) ? undefined : parseJson(last);
}

function errorCodeOf(c: Exited): string | undefined {
  const line = ErrorLine.safeParse(lastJson(c.stderr));
  return line.success ? line.data.error.code : undefined;
}

function errorLine(c: Exited, code: string | undefined, errors: PublishedErrors): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "error-line",
    expected,
    actual,
  });
  const exitCode = code === undefined ? undefined : errors[code]?.exitCode;
  return [
    ...(c.stdout === "" ? [] : [fail("nothing on stdout after a failure", c.stdout)]),
    ...(code === undefined
      ? [fail("an Error Line as the last line of stderr", lastLine(c.stderr))]
      : []),
    ...(exitCode === undefined || exitCode === c.exitCode
      ? []
      : [fail(`exit code ${exitCode}, the Exit Class of its code`, `exit code ${c.exitCode}`)]),
  ];
}

function internalError(code: string | undefined): Finding[] {
  if (code === undefined || !FAILURE_CLASS_CODES.has(code)) return [];
  return [{ check: "internal-error", expected: "no framework failure-class code", actual: code }];
}

function undeclaredCode(code: string | undefined, errors: PublishedErrors): Finding[] {
  if (code === undefined || Object.hasOwn(errors, code)) return [];
  return [
    {
      check: "undeclared-code",
      expected: "a code in the command's errors or the framework's codes in --schema",
      actual: code,
    },
  ];
}

const ANSI_ESCAPES = ["\u001b", "\u009b"];

function noAnsi(c: Exited): Finding[] {
  const line = `${c.stdout}\n${c.stderr}`
    .split("\n")
    .find((l) => ANSI_ESCAPES.some((mark) => l.includes(mark)));
  if (line === undefined) return [];
  return [
    { check: "no-ansi", expected: "no ANSI escape when piped", actual: JSON.stringify(line) },
  ];
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
