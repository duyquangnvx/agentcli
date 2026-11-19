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
const JOB_TEST_MS = 90_000;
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
    expect(new Set(jobCalls.map((c) => JSON.stringify(c.argv)))).toEqual(
      new Set([JSON.stringify(STATUS), JSON.stringify(START)]),
    );
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a job call gets JOB_WAIT_DEADLINE_MS, and one past it fails job-wait",
  async ({ at }) => {
    const body = `${DRY_RUN_LINE}
if (argv[0] === "status") setInterval(() => {}, 1000);
else setTimeout(() => out("{}"), ${SLOWER_THAN_A_CALL_MS});`;
    const started = Date.now();
    const { ran, failures } = await check(at, body, { schema: JOB_SCHEMA });
    expect(failures).toEqual([
      {
        check: "job-wait",
        argv: STATUS,
        expected: `exits within ${JOB_WAIT_DEADLINE_MS} ms`,
        actual: "still running; killed",
      },
      {
        check: "stdin-closed",
        argv: STATUS,
        expected: `exits within ${JOB_WAIT_DEADLINE_MS} ms with stdin an open pipe nobody writes`,
        actual: "still running; killed",
      },
    ]);
    expect(ran).toContain("job-wait");
    expect(Date.now() - started).toBeGreaterThanOrEqual(JOB_WAIT_DEADLINE_MS);
  },
  JOB_TEST_MS,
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
