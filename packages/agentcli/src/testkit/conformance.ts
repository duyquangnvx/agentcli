import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { jsonOrUndefined } from "../internal/json.ts";
import { OUTPUT_DIR_ENV } from "../internal/output-file-names.ts";
import {
  type Call,
  type CallOptions,
  call,
  type Exited,
  type Killed,
  OUTPUT_LIMIT_BYTES,
  resolveExecutable,
  type Spawner,
  type Stream,
} from "./call.ts";
import { LINES_BEFORE_DATA } from "./contract.ts";
import { CHECKS, type CheckId, type Failure, type Finding } from "./findings.ts";
import { hasKey, lastJson } from "./framework-line.ts";
import { judge, type PureCheck } from "./judge.ts";
import { DEFAULT_LIMITS, type Limits } from "./limits.ts";
import { judgeOutputFiles, placesOutputFiles } from "./output-files.ts";
import {
  callDeadline,
  type CliSchema,
  cliSchemaOf,
  type Deadline,
  type Example,
  plan,
  usageArgvs,
} from "./plan.ts";
import {
  afterSigterm,
  KILL_AFTER_SIGTERM_MS,
  killedWithoutSigterm,
  neverReadyWithin,
  outlivesSigterm,
  SIGTERM_AFTER_MS,
  stillRunning,
} from "./sigterm-grace.ts";

export type { CheckId, Failure } from "./findings.ts";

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

type Item = Judged | Task;
type Task = () => Promise<readonly Item[]>;
type Settled = { readonly judged: readonly Judged[] } | { readonly error: unknown };
type Caller = (argv: readonly string[], options?: CallOptions) => Promise<Call>;

const STACK_FRAME = /^\s+at \S/m;
const SUCCEEDED: readonly PureCheck[] = [
  "stdout-json",
  "stdout-binary",
  "content-in-data",
  "no-ansi",
];
const OUTPUT_FOLDER = "output";
const FAILED: readonly PureCheck[] = ["error-line", "internal-error", "undeclared-code", "no-ansi"];

/** Spawns the binary for each call and judges what it does against the agentcli Contract. */
export function checkConformance(options: ConformanceOptions): Promise<Conformance> {
  return checkConformanceWithin(options, DEFAULT_LIMITS);
}

export async function checkConformanceWithin(
  options: ConformanceOptions,
  limits: Limits,
): Promise<Conformance> {
  if (process.platform === "win32") {
    throw new Error(
      `checkConformance needs POSIX process groups and signals, which ${process.platform} lacks.`,
    );
  }
  const home = await mkdtemp(join(tmpdir(), "agentcli-testkit-"));
  try {
    const minimal = {
      HOME: home,
      XDG_CONFIG_HOME: home,
      NO_UPDATE_NOTIFIER: "1",
      [OUTPUT_DIR_ENV]: join(home, OUTPUT_FOLDER),
    };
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
    const callerFor =
      (on: Spawner): Caller =>
      (argv, callOptions) =>
        call(on, argv, {
          deadlineMs: limits.callDeadlineMs,
          killGraceMs: limits.killGraceMs,
          ...callOptions,
        });
    const run = callerFor(spawner);
    const runIsolated = callerFor(isolated);
    const callLimit = callDeadline(limits);
    const schemaCall = await run(["--schema"]);
    const schema =
      schemaCall.kind === "exited" && schemaCall.exitCode === 0
        ? cliSchemaOf(schemaCall.stdout)
        : undefined;
    const skip = new Set(options.skip);
    if (schemaCall.kind === "exited") rejectUnknownSkips(skip, schema);
    if (schema === undefined) {
      const judged = await runAll(
        [
          async () => [judgeOwn("help", await run(["--help"]), help, callLimit)],
          ...usageArgvs().map((argv) => async () => [
            judgeOwn("usage-exit", await run(argv), usageExit, callLimit),
          ]),
        ],
        limits.maxParallelCalls,
      );
      return summarize([
        ...(schemaCall.kind === "exited" ? [] : [judgeLimits(schemaCall, callLimit)]),
        ...judged,
      ]);
    }
    const { usage, examples, problems } = plan(schema, skip, limits);
    const judged = await runAll(
      [
        async () => judgeWithLimits("help", await run(["--help"]), help, callLimit),
        async () => judgeWithLimits("version", await run(["--version"]), version, callLimit),
        ...usage.map(
          (argv) => async () =>
            judgeWithLimits("usage-exit", await run(argv), usageExit, callLimit),
        ),
        ...examples.map((example) => async () => {
          const c = await run(example.argv, { deadlineMs: example.deadline.ms });
          return [
            judgeExample(c, example),
            ...(c.kind === "exited" ? afterExample(run, example, c, limits) : []),
          ];
        }),
        ...examples.flatMap(({ published, limited, deadline }) =>
          limited === undefined
            ? []
            : [
                async () => {
                  const c = await run(limited, { deadlineMs: deadline.ms });
                  return [
                    ...judgeWithLimits(
                      "list-limit",
                      c,
                      (e) => judge("list-limit", e, published),
                      deadline,
                    ),
                    ...(c.kind === "exited" ? frameworkLineFirst(run, c, deadline) : []),
                  ];
                },
              ],
        ),
        ...examples.flatMap(({ published, unconfirmed, deadline }) =>
          unconfirmed === undefined
            ? []
            : [
                async () =>
                  judgeWithLimits(
                    "destructive-guard",
                    await runIsolated(unconfirmed, { deadlineMs: deadline.ms }),
                    (e) => judge("destructive-guard", e, published),
                    deadline,
                  ),
              ],
        ),
        ...examples.map((example) => async () => [
          judgeStdinClosed(
            await run(example.argv, {
              condition: "stdin-open",
              deadlineMs: example.deadline.ms,
            }),
            example.deadline,
          ),
        ]),
      ],
      limits.maxParallelCalls,
    );
    return summarize([
      judgeLimits(schemaCall, callLimit),
      { ran: ["schema", ...problems.map((p) => p.check)], failures: problems },
      ...judged,
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const help = (c: Exited): Finding[] => judge("help", c);
const version = (c: Exited): Finding[] => judge("version", c);
const usageExit = (c: Exited): Finding[] => judge("usage-exit", c);

function afterExample(run: Caller, example: Example, c: Exited, limits: Limits): Item[] {
  const { published, deadline } = example;
  return [
    ...(published.command.effect === "destructive"
      ? [
          judgeOwn(
            "destructive-guard",
            c,
            (e) => judge("destructive-guard", e, published),
            deadline,
          ),
        ]
      : []),
    ...(published.command.job === undefined
      ? []
      : [judgeOwn("job-wait", c, (e) => judge("job-wait", e, published), deadline)]),
    ...frameworkLineFirst(run, c, deadline),
    ...outputFiles(published.command.output, c),
    ...(example.read ? pipesClosed(run, c, deadline) : []),
    ...(outlivesSigterm(c) ? [async () => [await sigtermGrace(run, c, limits)]] : []),
  ];
}

function outputFiles(output: unknown, c: Exited): Task[] {
  if (c.exitCode !== 0 || !placesOutputFiles(output)) return [];
  return [
    async () => [
      {
        ran: ["output-file"],
        failures: (await judgeOutputFiles(output, c)).map((f) => ({ ...f, argv: c.argv })),
      },
    ],
  ];
}

async function sigtermGrace(run: Caller, own: Exited, limits: Limits): Promise<Judged> {
  const deadline = callDeadline(limits);
  const c = await run(own.argv, {
    sigtermAfterMs: SIGTERM_AFTER_MS,
    killAfterSigtermMs: KILL_AFTER_SIGTERM_MS,
  });
  switch (c.kind) {
    case "exited":
      return c.afterSigtermMs === undefined
        ? { ran: [], failures: [] }
        : judgeOwn("sigterm-grace", c, (signalled) => afterSigterm(own, signalled), deadline);
    case "killed":
      return {
        ran: ["sigterm-grace"],
        failures: [{ ...killedFinding(c, deadline), argv: c.argv }],
      };
    case "overflowed":
      return judgeLimits(c, deadline);
  }
}

function killedFinding(c: Killed, deadline: Deadline): Omit<Failure, "argv"> {
  if (!c.signalledReady) return neverReadyWithin(deadline.ms);
  return c.sigtermSent ? stillRunning() : killedWithoutSigterm(deadline.ms, c.exitCode);
}

function rejectUnknownSkips(skip: ReadonlySet<string>, schema: CliSchema | undefined): void {
  const unknown = [...skip].filter((path) => !schema?.commands.some((c) => c.command === path));
  if (unknown.length > 0) {
    throw new Error(
      unknown.map((path) => `skip names "${path}", which is not a command in --schema.`).join(" "),
    );
  }
}

async function runAll(tasks: readonly Task[], limit: number): Promise<Judged[]> {
  const queue: (() => Promise<void>)[] = [];
  let active = 0;
  const pump = (): void => {
    while (active < limit) {
      const job = queue.shift();
      if (job === undefined) return;
      active += 1;
      void job().then(() => {
        active -= 1;
        pump();
      });
    }
  };
  const schedule = (task: Task): Promise<Settled> =>
    new Promise((resolve) => {
      queue.push(() =>
        task().then(
          (items) => {
            resolve(
              Promise.all(
                items.map((item) =>
                  typeof item === "function" ? schedule(item) : Promise.resolve({ judged: [item] }),
                ),
              ).then(merge),
            );
          },
          (error: unknown) => {
            resolve({ error });
          },
        ),
      );
    });
  const roots = tasks.map(schedule);
  pump();
  const settled = merge(await Promise.all(roots));
  if ("error" in settled) throw settled.error;
  return [...settled.judged];
}

function merge(settled: readonly Settled[]): Settled {
  const failed = settled.find((s) => "error" in s);
  return failed ?? { judged: settled.flatMap((s) => ("judged" in s ? s.judged : [])) };
}

function judgeWithLimits(
  check: CheckId,
  c: Call,
  findings: (c: Exited) => Finding[],
  deadline: Deadline,
): Judged[] {
  return [
    judgeLimits(c, deadline),
    ...(c.kind === "exited" ? [judgeOwn(check, c, findings, deadline)] : []),
  ];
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

function judgeLimits(c: Call, deadline: Deadline): Judged {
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

const killed = (deadline: Deadline): Omit<Finding, "check"> => ({
  expected: `exits within ${deadline.ms} ms`,
  actual: "still running; killed",
});

function judgeOwn(
  check: CheckId,
  c: Call,
  findings: (c: Exited) => Finding[],
  deadline: Deadline,
): Judged {
  switch (c.kind) {
    case "exited":
      return { ran: [check], failures: findings(c).map((f) => ({ ...f, argv: c.argv })) };
    case "killed":
      return { ran: [check], failures: [{ check, argv: c.argv, ...killed(deadline) }] };
    case "overflowed":
      return { ran: ["output-limit"], failures: judgeLimits(c, deadline).failures };
  }
}

function judgeExample(c: Call, { published, deadline }: Example): Judged {
  if (c.kind !== "exited") return judgeLimits(c, deadline);
  const checks = c.exitCode === 0 ? SUCCEEDED : FAILED;
  return {
    ran: [deadline.check, "output-limit", ...checks],
    failures: checks
      .flatMap((check) => judge(check, c, published))
      .map((f) => ({ ...f, argv: c.argv })),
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

const pipesClosed = (run: Caller, open: Exited, deadline: Deadline): Task[] =>
  (["stdout", "stderr"] as const).map((stream) => async () => [
    judgePipeClosed(
      await run(open.argv, { condition: `${stream}-closed`, deadlineMs: deadline.ms }),
      stream,
      open,
      deadline,
    ),
  ]);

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

function frameworkLineFirst(run: Caller, open: Exited, deadline: Deadline): Task[] {
  if (open.exitCode !== 0) return [];
  const last = lastJson(open.stderr);
  const key = LINES_BEFORE_DATA.find((k) => hasKey(last, k));
  if (key === undefined) return [];
  return [
    async () =>
      judgeWithLimits(
        "framework-line-first",
        await run(open.argv, { condition: "merged", deadlineMs: deadline.ms }),
        lineBeforeData(key),
        deadline,
      ),
  ];
}

const lineBeforeData =
  (key: string) =>
  (c: Exited): Finding[] => {
    const lines = c.stdout.split("\n");
    const at = lines.findIndex((line) => hasKey(jsonOrUndefined(line), key));
    const data = at === -1 ? undefined : jsonOrUndefined(lines.slice(at + 1).join("\n"));
    if (data !== undefined) return [];
    return [
      {
        check: "framework-line-first",
        expected: `the ${key} line before the data under 2>&1`,
        actual: c.stdout,
      },
    ];
  };
