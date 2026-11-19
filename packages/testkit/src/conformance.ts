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
  resolveExecutable,
  type Spawner,
  type Stream,
} from "./call.ts";
import {
  commandLineOf,
  errorCodeOf,
  hasKey,
  lastJson,
  lastLine,
  parseJson,
} from "./framework-line.ts";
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
  "job-wait",
  "framework-line-first",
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

interface Deadline {
  readonly check: Extract<CheckId, "deadline" | "job-wait">;
  readonly ms: number;
}

const JOB_WAIT_DEADLINE_MS = 40_000;
const CALL: Deadline = { check: "deadline", ms: CALL_DEADLINE_MS };
const JOB: Deadline = { check: "job-wait", ms: JOB_WAIT_DEADLINE_MS };

const MAX_PARALLEL_CALLS = availableParallelism();
const UNKNOWN_COMMAND = "agentcli-testkit-unknown-command";
const UNKNOWN_FLAG = "--agentcli-testkit-unknown-flag";
const USAGE_EXIT_CODE = 2;
const LIST_LIMIT = ["--limit", "1"];
const DRY_RUN = "--dry-run";
const NO_WAIT = ["--wait", "0"];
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
  job: z.object({ resume: z.string() }).optional(),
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
    const env = {
      ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
      ...minimal,
      ...options.env,
    };
    const cwd = options.cwd ?? home;
    const [file = "", ...args] = options.command;
    const command = [await resolveExecutable(file, env.PATH, cwd), ...args];
    const spawner: Spawner = { command, env, cwd };
    const path = spawner.env.PATH;
    const isolated: Spawner = {
      command,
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
          const { deadline } = example;
          const c = await call(spawner, example.argv, { deadlineMs: deadline.ms });
          return [
            judgeExample(c, example.errors, deadline),
            ...(c.kind === "exited"
              ? [
                  ...(example.command.effect === "destructive"
                    ? [judgeOwn("destructive-guard", c, dryRunLine(schema, example.command))]
                    : []),
                  ...(example.command.job === undefined
                    ? []
                    : [judgeOwn("job-wait", c, jobNext(schema))]),
                  ...(await frameworkLineFirst(spawner, c, deadline)),
                  ...(example.read ? await pipesClosed(spawner, c, deadline) : []),
                ]
              : []),
          ];
        }),
        ...examples
          .filter((example) => example.pagesWithLimit)
          .map((example) => async () => {
            const { deadline } = example;
            const argv = withFlags(example.command, example.argv, LIST_LIMIT);
            const c = await call(spawner, argv, { deadlineMs: deadline.ms });
            return [
              ...judgeWithLimits("list-limit", c, listLimit(schema, example.errors), deadline),
              ...(c.kind === "exited" ? await frameworkLineFirst(spawner, c, deadline) : []),
            ];
          }),
        ...examples.flatMap(({ unconfirmed, deadline }) =>
          unconfirmed === undefined
            ? []
            : [
                async () =>
                  judgeWithLimits(
                    "destructive-guard",
                    await call(isolated, unconfirmed, { deadlineMs: deadline.ms }),
                    guarded,
                    deadline,
                  ),
              ],
        ),
        ...examples.map((example) => async () => [
          judgeStdinClosed(
            await call(spawner, example.argv, {
              condition: "stdin-open",
              deadlineMs: example.deadline.ms,
            }),
            example.deadline,
          ),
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

function judgeWithLimits(
  check: CheckId,
  c: Call,
  findings: (c: Exited) => Finding[],
  deadline: Deadline = CALL,
): Judged[] {
  return [judgeLimits(c, deadline), ...(c.kind === "exited" ? [judgeOwn(check, c, findings)] : [])];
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
  readonly deadline: Deadline;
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
  const dryRunning = (a: (typeof authored)[number]): boolean =>
    a.command.effect !== "read" && carriesDryRun(a.argv);
  const runnable = authored.filter(
    (a) => a.runs === a.command.command && !confirming(a) && !dryRunning(a),
  );
  return {
    examples: runnable.map(({ command, argv }, index) => {
      const read = command.effect === "read";
      const first = runnable.findIndex((a) => a.command === command) === index;
      const noWait = command.job === undefined ? [] : NO_WAIT;
      return {
        command,
        argv: withFlags(command, argv, [...(read ? [] : [DRY_RUN]), ...noWait]),
        authored: argv,
        errors: { ...schema.errors, ...command.errors },
        read,
        pagesWithLimit: read && first && command.list !== undefined,
        unconfirmed:
          command.effect === "destructive" ? withFlags(command, argv, noWait) : undefined,
        deadline: command.job === undefined ? CALL : JOB,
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
      {
        ran: ["schema"],
        failures: authored
          .filter((a) => a.runs === a.command.command && dryRunning(a))
          .map(({ command, argv, line }) => ({
            check: "schema",
            argv,
            expected: `an example of ${command.command} without ${DRY_RUN}, which the testkit adds`,
            actual: line,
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

const NO_DRY_RUN = "--no-dry-run";

const carriesDryRun = (argv: readonly string[]): boolean =>
  flagWords(argv).some((word) =>
    [DRY_RUN, NO_DRY_RUN].some((flag) => word === flag || word.startsWith(`${flag}=`)),
  );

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
  const replaced = new Set(flags.filter((flag) => VALUED_FLAGS.has(flag)));
  return [...argv.slice(0, depth), ...flags, ...without(replaced, argv.slice(depth))];
};

const VALUED_FLAGS: ReadonlySet<string> = new Set(["--limit", "--wait"]);

function without(names: ReadonlySet<string>, words: readonly string[]): string[] {
  const end = words.indexOf(END_OF_FLAGS);
  const flags = end === -1 ? words : words.slice(0, end);
  const kept: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const word = flags[i] ?? "";
    if (names.has(word)) i++;
    else if (![...names].some((name) => word.startsWith(`${name}=`))) kept.push(word);
  }
  return [...kept, ...(end === -1 ? [] : words.slice(end))];
}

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

function judgeLimits(c: Call, deadline: Deadline = CALL): Judged {
  const ran: CheckId[] = [deadline.check, "output-limit"];
  switch (c.kind) {
    case "exited":
      return { ran, failures: [] };
    case "killed":
      return {
        ran,
        failures: [{ check: deadline.check, argv: c.argv, ...killed(deadline) }],
      };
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

const killed = (deadline: Deadline = CALL): Omit<Finding, "check"> => ({
  expected: `exits within ${deadline.ms} ms`,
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

function judgeExample(c: Call, errors: PublishedErrors, deadline: Deadline): Judged {
  if (c.kind !== "exited") return judgeLimits(c, deadline);
  if (c.exitCode === 0) {
    return {
      ran: [deadline.check, "output-limit", "stdout-json", "no-ansi"],
      failures: [...stdoutJson(c), ...noAnsi(c)].map((f) => ({ ...f, argv: c.argv })),
    };
  }
  const code = errorCodeOf(c.stderr);
  return {
    ran: [
      deadline.check,
      "output-limit",
      "error-line",
      "internal-error",
      "undeclared-code",
      "no-ansi",
    ],
    failures: [
      ...errorLine(c, code, errors),
      ...internalError(code),
      ...undeclaredCode(code, errors),
      ...noAnsi(c),
    ].map((f) => ({ ...f, argv: c.argv })),
  };
}

function judgeStdinClosed(c: Call, deadline: Deadline): Judged {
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
            expected: `exits within ${deadline.ms} ms with stdin an open pipe nobody writes`,
            actual: killed(deadline).actual,
          },
        ],
      };
    case "overflowed":
      return judgeLimits(c, deadline);
  }
}

async function pipesClosed(spawner: Spawner, open: Exited, deadline: Deadline): Promise<Judged[]> {
  const judged: Judged[] = [];
  for (const stream of ["stdout", "stderr"] as const) {
    const c = await call(spawner, open.argv, {
      condition: `${stream}-closed`,
      deadlineMs: deadline.ms,
    });
    judged.push(judgePipeClosed(c, stream, open, deadline));
  }
  return judged;
}

function judgePipeClosed(c: Call, stream: Stream, open: Exited, deadline: Deadline): Judged {
  if (c.kind !== "exited") return judgeLimits(c, deadline);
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
      const code = errorCodeOf(c.stderr);
      return [
        ...errorLine(c, code, errors),
        ...internalError(code),
        ...undeclaredCode(code, errors),
      ].map((f) => ({ ...f, check: "list-limit" }));
    }
    return firstPage(schema, c);
  };

function firstPage(schema: CliSchema, c: Exited): Finding[] {
  const fail = (expected: string, actual: string): Finding => ({
    check: "list-limit",
    expected,
    actual,
  });
  const items = parseJson(c.stdout);
  const next = commandLineOf(c.stderr, "next");
  return [
    ...(Array.isArray(items) && items.length <= 1
      ? []
      : [fail("at most one item with --limit 1", c.stdout)]),
    ...(next.kind === "malformed" ? [fail(MALFORMED_NEXT, next.line)] : []),
    ...(next.kind !== "command" || commandRunBy(schema, afterCliName(next.command)) !== undefined
      ? []
      : [
          fail(
            "a next.command whose words after the CLI name run a command in --schema",
            next.command,
          ),
        ]),
  ];
}

const MALFORMED_NEXT = "a Next Line whose next.command is a string";

const jobNext =
  (schema: CliSchema) =>
  (c: Exited): Finding[] => {
    const next = commandLineOf(c.stderr, "next");
    switch (next.kind) {
      case "none":
        return [];
      case "malformed":
        return [{ check: "job-wait", expected: MALFORMED_NEXT, actual: next.line }];
      case "command": {
        const runs = commandRunBy(schema, afterCliName(next.command));
        const named = schema.commands.find((command) => command.command === runs);
        if (named?.effect === "read" && named.job?.resume === named.command) return [];
        return [
          {
            check: "job-wait",
            expected: "a next.command whose words after the CLI name run a read job in --schema",
            actual: next.command,
          },
        ];
      }
    }
  };

const LINES_BEFORE_DATA = ["next", "dryRun"] as const;

async function frameworkLineFirst(
  spawner: Spawner,
  open: Exited,
  deadline: Deadline,
): Promise<Judged[]> {
  if (open.exitCode !== 0) return [];
  const last = lastJson(open.stderr);
  const key = LINES_BEFORE_DATA.find((k) => hasKey(last, k));
  if (key === undefined) return [];
  const merged = await call(spawner, open.argv, { condition: "merged", deadlineMs: deadline.ms });
  return judgeWithLimits("framework-line-first", merged, lineBeforeData(key), deadline);
}

const lineBeforeData =
  (key: string) =>
  (c: Exited): Finding[] => {
    const lines = c.stdout.split("\n");
    const at = lines.findIndex((line) => hasKey(parseJson(line), key));
    const data = at === -1 ? undefined : parseJson(lines.slice(at + 1).join("\n"));
    if (data !== undefined) return [];
    return [
      {
        check: "framework-line-first",
        expected: `the ${key} line before the data under 2>&1`,
        actual: c.stdout,
      },
    ];
  };

const dryRunLine =
  (schema: CliSchema, command: PublishedCommand) =>
  (c: Exited): Finding[] => {
    const fail = (expected: string, actual: string): Finding => ({
      check: "destructive-guard",
      expected,
      actual,
    });
    const line = commandLineOf(c.stderr, "dryRun");
    if (line.kind === "none") return [];
    if (line.kind === "malformed") {
      return [fail("a dryRun line whose dryRun.command is a string", line.line)];
    }
    const confirmed = line.command;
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

function guarded(c: Exited): Finding[] {
  if (c.exitCode === USAGE_EXIT_CODE && errorCodeOf(c.stderr) === CONFIRMATION_REQUIRED) return [];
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
