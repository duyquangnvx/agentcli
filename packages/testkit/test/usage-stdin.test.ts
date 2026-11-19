import { join } from "node:path";
import { expect } from "vitest";
import { checkConformance } from "../src/index.ts";
import {
  CONFIRMATION_GUARD,
  CONFORMING_USAGE,
  check,
  EXAMPLE_COMMANDS,
  exampleCalls,
  isRunning,
  killStrays,
  PASSING,
  pidsIn,
  SCHEMA,
  SPAWN_TEST_MS,
  test,
} from "./fake.ts";

test.concurrent(
  "a binary that reads stdin to the end fails stdin-closed alone, and its process group is killed",
  async ({ at }) => {
    const pids = join(at.dir, "grandchildren");
    const body = `if (stdin === "pipe") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
}
process.stdin.resume();
process.stdin.on("end", () => out("{}"));`;
    const { ran, failures } = await check(at, body);
    const grandchildren = await pidsIn(pids);
    try {
      expect(ran).toEqual(PASSING);
      expect(failures.map((f) => [f.check, f.argv]).sort()).toEqual([
        ["stdin-closed", ["make", "--dry-run"]],
        ["stdin-closed", ["show", "a b"]],
        ["stdin-closed", ["wipe", "--dry-run", "x"]],
      ]);
      const piped = (await at.calls()).filter((c) => c.stdin === "pipe");
      expect(piped).toHaveLength(3);
      expect([...piped.map((c) => c.pid), ...grandchildren].filter(isRunning)).toEqual([]);
    } finally {
      killStrays(grandchildren);
    }
  },
  SPAWN_TEST_MS,
);

test(
  "an unknown command or unknown flag that exits 1 fails usage-exit",
  async ({ at }) => {
    const usage = `if (argv[0] === "--help") { out("Usage: fake"); process.exit(0); }
if (!["show", "make", "wipe"].includes(argv[0])) { fail("USAGE", 1); process.exit(); }${CONFIRMATION_GUARD}`;
    const { ran, failures } = await check(at, 'out("{}")', { usage });
    expect(ran).toContain("usage-exit");
    expect(failures).toEqual([
      expect.objectContaining({
        check: "usage-exit",
        expected: "exit code 2",
        actual: "exit code 1",
      }),
      expect.objectContaining({
        check: "usage-exit",
        expected: "exit code 2",
        actual: "exit code 1",
      }),
    ]);
    const argvs = failures.map((f) => f.argv);
    expect(argvs.filter((argv) => argv[0]?.startsWith("--"))).toHaveLength(1);
  },
  SPAWN_TEST_MS,
);

test(
  "the unknown command and unknown flag name no command or global flag in --schema",
  async ({ at }) => {
    await check(at, 'out("{}")');
    const usageArgvs = (await at.calls())
      .map((c) => c.argv)
      .filter((argv) => argv[0] !== "--schema" && argv[0] !== "--help")
      .filter((argv) => !EXAMPLE_COMMANDS.has(argv[0] ?? ""));
    const word = usageArgvs.find((argv) => !argv[0]?.startsWith("--"))?.[0] ?? "";
    const flag = usageArgvs.find((argv) => argv[0]?.startsWith("--"))?.[0] ?? "";
    const schema = {
      ...SCHEMA,
      globalFlags: { [flag]: "Taken." },
      commands: [
        ...SCHEMA.commands,
        {
          command: `${word} sub`,
          description: "Taken.",
          usage: `fake ${word} sub`,
          effect: "read",
        },
      ],
    };
    const usage = `if (argv[0] === "--help") { out("Usage: fake"); process.exit(0); }
if (argv[0] !== ${JSON.stringify(word)} && argv[0] !== ${JSON.stringify(flag)}) {${CONFORMING_USAGE}
}`;
    const { failures } = await check(at, 'out("{}")', { schema, usage });
    expect(failures).toEqual([]);
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a read example that crashes on a closed stdout fails pipe-closed",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      'process.stdout.on("error", (error) => { throw error; }); out("{}")',
    );
    expect(ran).toContain("pipe-closed");
    expect(failures).toEqual([
      expect.objectContaining({
        check: "pipe-closed",
        argv: ["show", "a b"],
        expected: "with stdout closed, no stack on stderr",
        actual: expect.stringContaining("EPIPE"),
      }),
      {
        check: "pipe-closed",
        argv: ["show", "a b"],
        expected: "with stdout closed, exit code 0, as with both pipes open",
        actual: "exit code 1",
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a read example that exits with another code on a closed stderr fails pipe-closed",
  async ({ at }) => {
    const { failures } = await check(
      at,
      'process.stderr.on("error", () => process.exit(1)); argv[0] === "show" ? fail("NOT_FOUND", 3) : out("{}")',
    );
    expect(failures).toEqual([
      {
        check: "pipe-closed",
        argv: ["show", "a b"],
        expected: "with stderr closed, exit code 3, as with both pipes open",
        actual: "exit code 1",
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "write and destructive examples get no pipe-closed calls",
  async ({ at }) => {
    const { ran } = await check(at, 'if (argv[0] === "show") process.exit(0); else out("{}")', {
      schema: { ...SCHEMA, commands: SCHEMA.commands.filter((c) => c.effect !== "read") },
    });
    expect(ran).not.toContain("pipe-closed");
    expect(
      (await exampleCalls(at))
        .filter((c) => c.stdin === "eof")
        .map((c) => c.argv)
        .sort(),
    ).toEqual([
      ["make", "--dry-run"],
      ["wipe", "--dry-run", "x"],
      ["wipe", "x"],
    ]);
  },
  SPAWN_TEST_MS,
);

const GATE_RUNS = 5;

test(
  "a read example that writes at once and dies on a closed stdout fails pipe-closed every time",
  async ({ at }) => {
    const [node = "", fake = ""] = await at.fake('out("{}")');
    const command = [
      "/bin/sh",
      "-c",
      'if [ "$2" = show ]; then printf "{}\\n"; exit 0; fi; exec "$0" "$@"',
      node,
      fake,
    ];
    for (let run = 0; run < GATE_RUNS; run++) {
      const { failures } = await checkConformance({ command });
      expect(failures).toContainEqual({
        check: "pipe-closed",
        argv: ["show", "a b"],
        expected: "with stdout closed, exit code 0, as with both pipes open",
        actual: "exit code 141",
      });
    }
  },
  GATE_RUNS * SPAWN_TEST_MS,
);
