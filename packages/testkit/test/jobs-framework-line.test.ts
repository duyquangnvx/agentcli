import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { checkConformance } from "../src/index.ts";
import { check, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

const JOB_SCHEMA = {
  ...SCHEMA,
  commands: [
    {
      command: "status",
      description: "Show a deploy, waiting until it finishes.",
      usage: "fake status <id> [--wait <seconds>]",
      effect: "read",
      job: { resume: "status" },
      input: { type: "object" },
      examples: [{ line: "fake status d-1", argv: ["status", "d-1"] }],
    },
    {
      command: "start",
      description: "Start a deploy and wait until it finishes.",
      usage: "fake start <app> [--wait <seconds>]",
      effect: "write",
      job: { resume: "status" },
      input: { type: "object" },
      examples: [{ line: "fake start web", argv: ["start", "web"] }],
    },
  ],
};

const STATUS = ["status", "--wait", "0", "d-1"];
const START = ["start", "--dry-run", "--wait", "0", "web"];
const JOB_WAIT_DEADLINE_MS = 40_000;
const KILL_GRACE_MS = 5_000;
const SLOWER_THAN_A_CALL_MS = 12_000;

const line = (value: unknown): string => JSON.stringify(JSON.stringify(value));

const DRY_RUN_LINE = `if (argv[0] === "start") err(${line({ dryRun: { command: "fake start web" } })});`;

test(
  "every Job Command call gets --wait 0 right after its path, and a write job runs only with --dry-run",
  async ({ at }) => {
    const { ran, failures } = await check(at, `${DRY_RUN_LINE} out("{}");`, {
      schema: JOB_SCHEMA,
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("job-wait");
    const jobCalls = (await at.calls()).filter((c) =>
      ["status", "start"].includes(c.argv[0] ?? ""),
    );
    const own = (argv: string[], times: number) => Array<string[]>(times).fill(argv);
    const OWN_STDIN_AND_CLOSED_PIPES = 4;
    const OWN_STDIN_AND_2_TO_1 = 3;
    expect(jobCalls.map((c) => c.argv).sort()).toEqual(
      [...own(STATUS, OWN_STDIN_AND_CLOSED_PIPES), ...own(START, OWN_STDIN_AND_2_TO_1)].sort(),
    );
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a Job Command call past JOB_WAIT_DEADLINE_MS fails job-wait",
  async ({ at }) => {
    const body = `${DRY_RUN_LINE}
if (argv[0] === "status" && stdin === "eof") setInterval(() => {}, 1000);
else out("{}");`;
    const started = Date.now();
    const { ran, failures } = await check(at, body, { schema: JOB_SCHEMA });
    expect(failures).toEqual([
      {
        check: "job-wait",
        argv: STATUS,
        expected: `exits within ${JOB_WAIT_DEADLINE_MS} ms`,
        actual: "still running; killed",
      },
    ]);
    expect(ran).toContain("job-wait");
    expect(Date.now() - started).toBeGreaterThanOrEqual(JOB_WAIT_DEADLINE_MS);
  },
  JOB_WAIT_DEADLINE_MS + KILL_GRACE_MS + SPAWN_TEST_MS,
);

test.concurrent(
  "a Job Command call may run past the 10 s deadline of other calls",
  async ({ at }) => {
    const body = `process.on("SIGTERM", () => process.exit(143));
if (argv[0] === "start" && stdin === "eof") setTimeout(() => out("{}"), ${SLOWER_THAN_A_CALL_MS});
else out("{}");`;
    const started = Date.now();
    const { failures } = await check(at, body, { schema: JOB_SCHEMA });
    expect(failures).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(SLOWER_THAN_A_CALL_MS);
  },
  SLOWER_THAN_A_CALL_MS + SPAWN_TEST_MS,
);

const statusWithNext = (next: unknown) =>
  `${DRY_RUN_LINE} if (argv[0] === "status") err(${line({ next })}); out("{}");`;

test(
  "a job's next naming no read job in --schema fails job-wait",
  async ({ at }) => {
    const failures = async (next: unknown) =>
      (await check(at, statusWithNext(next), { schema: JOB_SCHEMA })).failures;
    expect(await failures({ command: "fake status d-1" })).toEqual([]);
    const expected = "a next.command whose words after the CLI name run a read job in --schema";
    for (const command of ["fake start web", "fake show x", "fake"]) {
      expect(await failures({ command })).toEqual([
        { check: "job-wait", argv: STATUS, expected, actual: command },
      ]);
    }
    expect(await failures({ command: 7 })).toEqual([
      {
        check: "job-wait",
        argv: STATUS,
        expected: "a Next Line whose next.command is a string",
        actual: '{"next":{"command":7}}',
      },
    ]);
  },
  6 * SPAWN_TEST_MS,
);

test(
  "a call that writes its Framework Line after the data under 2>&1 fails framework-line-first",
  async ({ at }) => {
    const after = `if (argv[0] === "status") { out("{}"); err(${line({ next: { command: "fake status d-1" } })}); }
else if (argv[0] === "start") { out("{}"); err(${line({ dryRun: { command: "fake start web" } })}); }
else out("{}");`;
    const { ran, failures } = await check(at, after, { schema: JOB_SCHEMA });
    expect(failures).toEqual([
      {
        check: "framework-line-first",
        argv: STATUS,
        expected: "the next line before the data under 2>&1",
        actual: '{}\n{"next":{"command":"fake status d-1"}}\n',
      },
      {
        check: "framework-line-first",
        argv: START,
        expected: "the dryRun line before the data under 2>&1",
        actual: '{}\n{"dryRun":{"command":"fake start web"}}\n',
      },
    ]);
    expect(ran).toContain("framework-line-first");
  },
  SPAWN_TEST_MS,
);

const LIST_SCHEMA = {
  ...SCHEMA,
  commands: [
    {
      command: "items",
      description: "List items.",
      usage: "fake items [flags]",
      effect: "read",
      list: { limit: 50 },
      input: { type: "object" },
      examples: [{ line: "fake items --tag a", argv: ["items", "--tag", "a"] }],
    },
  ],
};

test(
  "a --limit 1 call whose next comes after the data under 2>&1 fails framework-line-first",
  async ({ at }) => {
    const next = line({ next: { command: "fake items --limit 1 --cursor 1" } });
    const failures = async (body: string) =>
      (
        await check(at, `if (argv.includes("--limit")) { ${body} } else out("[]");`, {
          schema: LIST_SCHEMA,
        })
      ).failures;
    expect(await failures(`err(${next}); out("[]");`)).toEqual([]);
    expect(await failures(`out("[]"); err(${next});`)).toEqual([
      {
        check: "framework-line-first",
        argv: ["items", "--limit", "1", "--tag", "a"],
        expected: "the next line before the data under 2>&1",
        actual: '[]\n{"next":{"command":"fake items --limit 1 --cursor 1"}}\n',
      },
    ]);
  },
  2 * SPAWN_TEST_MS,
);

const jobCli = fileURLToPath(new URL("./fixtures/job-cli.ts", import.meta.url));

test(
  "a CLI on the kernel with a read job and a write job passes job-wait and framework-line-first",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", jobCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toEqual(expect.arrayContaining(["job-wait", "framework-line-first"]));
  },
  SPAWN_TEST_MS,
);
