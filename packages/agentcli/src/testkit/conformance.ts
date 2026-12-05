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
  EXIT_AFTER_SIGTERM,
  KILL_AFTER_SIGTERM_MS,
  neverReadyWithin,
  outlivesSigterm,
  SIGTERM_AFTER_MS,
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

type Bound = Omit<Deadline, "check"> & { readonly check: CheckId; readonly expected: string };

interface Verdict {
  readonly ran: readonly CheckId[];
  readonly findings: readonly Finding[];
  readonly next?: readonly Task[];
}

const STACK_FRAME = /^\s+at \S/m;
const SUCCEEDED: readonly PureCheck[] = [
  "stdout-json",
  "stdout-binary",
  "content-in-data",
  "no-ansi",
];
const OUTPUT_FOLDER = "output";
const FAILED: readonly PureCheck[] = ["error-line", "internal-error", "undeclared-code", "no-ansi"];
const NO_VERDICT: Verdict = { ran: [], findings: [] };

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
    const callLimit = within(callDeadline(limits));
    const schemaCall = await run(["--schema"]);
    const schema =
      schemaCall.kind === "exited" && schemaCall.exitCode === 0
        ? cliSchemaOf(schemaCall.stdout)
        : undefined;
    const skip = new Set(options.skip);
    if (schemaCall.kind === "exited") rejectUnknownSkips(skip, schema);
    const ownCalls: Task[] = [
      async () => judgeCall(schemaCall, callLimit),
      async () => judgeCall(await run(["--help"]), callLimit, judgedBy("help", help)),
    ];
    if (schema === undefined) {
      const judged = await runAll(
        [
          ...ownCalls,
          ...usageArgvs().map(
            (argv) => async () =>
              judgeCall(await run(argv), callLimit, judgedBy("usage-exit", usageExit)),
          ),
        ],
        limits.maxParallelCalls,
      );
      return summarize(judged);
    }
    const { usage, examples, problems } = plan(schema, skip, limits);
    const judged = await runAll(
      [
        ...ownCalls,
        async () => judgeCall(await run(["--version"]), callLimit, judgedBy("version", version)),
        ...usage.map(
          (argv) => async () =>
            judgeCall(await run(argv), callLimit, judgedBy("usage-exit", usageExit)),
        ),
        ...examples.map(
          (example) => async () =>
            judgeCall(
              await run(example.argv, { deadlineMs: example.deadline.ms }),
              within(example.deadline),
              (c) => judgeExample(run, example, c, limits),
            ),
        ),
        ...examples.flatMap(({ published, limited, deadline }) =>
          limited === undefined
            ? []
            : [
                async () =>
                  judgeCall(
                    await run(limited, { deadlineMs: deadline.ms }),
                    within(deadline),
                    (c) => ({
                      ran: ["list-limit"],
                      findings: judge("list-limit", c, published),
                      next: frameworkLineFirst(run, c, deadline),
                    }),
                  ),
              ],
        ),
        ...examples.flatMap(({ published, unconfirmed, deadline }) =>
          unconfirmed === undefined
            ? []
            : [
                async () =>
                  judgeCall(
                    await runIsolated(unconfirmed, { deadlineMs: deadline.ms }),
                    within(deadline),
                    judgedBy("destructive-guard", (c) => judge("destructive-guard", c, published)),
                  ),
              ],
        ),
        ...examples.map(
          ({ argv, deadline }) =>
            async () =>
              judgeCall(await run(argv, { condition: "stdin-open", deadlineMs: deadline.ms }), {
                ...within(deadline, " with stdin an open pipe nobody writes"),
                check: "stdin-closed",
              }),
        ),
      ],
      limits.maxParallelCalls,
    );
    return summarize([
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

const within = ({ check, ms }: Deadline, condition = ""): Bound => ({
  check,
  ms,
  expected: `exits within ${ms} ms${condition}`,
});

const judgedBy =
  (check: CheckId, findings: (c: Exited) => readonly Finding[]) =>
  (c: Exited): Verdict => ({ ran: [check], findings: findings(c) });

function judgeCall(
  c: Call,
  bound: Bound,
  verdict: (c: Exited) => Verdict = () => NO_VERDICT,
): readonly Item[] {
  const ran: CheckId[] = [bound.check, "output-limit"];
  switch (c.kind) {
    case "exited": {
      const own = verdict(c);
      return [
        { ran: [...ran, ...own.ran], failures: own.findings.map((f) => ({ ...f, argv: c.argv })) },
        ...(own.next ?? []),
      ];
    }
    case "killed": {
      const failure: Failure = { ...killedFinding(c, bound), argv: c.argv };
      return [{ ran: [...ran, failure.check], failures: [failure] }];
    }
    case "overflowed":
      return [
        {
          ran,
          failures: [
            {
              check: "output-limit",
              argv: c.argv,
              expected: `at most ${OUTPUT_LIMIT_BYTES} bytes on ${c.stream}`,
              actual: `more than ${OUTPUT_LIMIT_BYTES} bytes on ${c.stream}; killed`,
            },
          ],
        },
      ];
  }
}

function killedFinding(c: Killed, bound: Bound): Finding {
  const killedAt = (limit: string): string =>
    c.exitCode === undefined
      ? "still running; killed"
      : `exit code ${c.exitCode}, but its stdout or stderr stayed open until ${limit}; killed`;
  switch (c.stage) {
    case "before-ready":
      return neverReadyWithin(bound.ms);
    case "after-sigterm":
      return {
        check: "sigterm-grace",
        expected: EXIT_AFTER_SIGTERM,
        actual: killedAt(`${KILL_AFTER_SIGTERM_MS} ms after SIGTERM`),
      };
    case "deadline":
      return {
        check: bound.check,
        expected: bound.expected,
        actual: killedAt(`the ${bound.ms} ms deadline`),
      };
  }
}

function judgeExample(run: Caller, example: Example, c: Exited, limits: Limits): Verdict {
  const { published, deadline } = example;
  const own = (check: PureCheck): Verdict => ({
    ran: [check],
    findings: judge(check, c, published),
  });
  const verdicts: Verdict[] = [
    ...(c.exitCode === 0 ? SUCCEEDED : FAILED).map(own),
    ...(published.command.effect === "destructive" ? [own("destructive-guard")] : []),
    ...(published.command.job === undefined ? [] : [own("job-wait")]),
  ];
  return {
    ran: verdicts.flatMap((v) => v.ran),
    findings: verdicts.flatMap((v) => v.findings),
    next: [
      ...frameworkLineFirst(run, c, deadline),
      ...outputFiles(published.command.output, c),
      ...(example.read ? pipesClosed(run, c, deadline) : []),
      ...(outlivesSigterm(c) ? [async () => sigtermGrace(run, c, limits)] : []),
    ],
  };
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

async function sigtermGrace(run: Caller, own: Exited, limits: Limits): Promise<readonly Item[]> {
  const signalled = await run(own.argv, {
    sigtermAfterMs: SIGTERM_AFTER_MS,
    killAfterSigtermMs: KILL_AFTER_SIGTERM_MS,
  });
  return judgeCall(signalled, within(callDeadline(limits)), (c) =>
    c.afterSigtermMs === undefined
      ? NO_VERDICT
      : { ran: ["sigterm-grace"], findings: afterSigterm(own, c) },
  );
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

const pipesClosed = (run: Caller, open: Exited, deadline: Deadline): Task[] =>
  (["stdout", "stderr"] as const).map(
    (stream) => async () =>
      judgeCall(
        await run(open.argv, { condition: `${stream}-closed`, deadlineMs: deadline.ms }),
        within(deadline),
        (c) => judgePipeClosed(c, stream, open),
      ),
  );

function judgePipeClosed(c: Exited, stream: Stream, open: Exited): Verdict {
  const fail = (expected: string, actual: string): Finding => ({
    check: "pipe-closed",
    expected: `with ${stream} closed, ${expected}`,
    actual,
  });
  return {
    ran: ["pipe-closed"],
    findings: [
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
      judgeCall(
        await run(open.argv, { condition: "merged", deadlineMs: deadline.ms }),
        within(deadline),
        judgedBy("framework-line-first", lineBeforeData(key)),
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
