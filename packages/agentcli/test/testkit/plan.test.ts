import { describe, expect, test } from "vitest";

import { DEFAULT_LIMITS } from "../../src/testkit/limits.ts";
import {
  type CliSchema,
  cliSchemaOf,
  type PublishedCommand,
  type PublishedExample,
  plan,
  usageArgvs,
} from "../../src/testkit/plan.ts";

const SHOW: PublishedCommand = {
  command: "show",
  effect: "read",
  errors: { NOT_FOUND: { exitCode: 3 } },
  examples: [{ line: "fake show 'a b'", argv: ["show", "a b"] }],
};
const MAKE: PublishedCommand = {
  command: "make",
  effect: "write",
  examples: [{ line: "fake make", argv: ["make"] }],
};
const WIPE: PublishedCommand = {
  command: "wipe",
  effect: "destructive",
  target: "name",
  examples: [{ line: "fake wipe x", argv: ["wipe", "x"] }],
};

const SCHEMA: CliSchema = {
  globalFlags: {},
  errors: { INTERNAL: { exitCode: 1 }, CONFIRMATION_REQUIRED: { exitCode: 2 } },
  commands: [SHOW, MAKE, WIPE],
};

const NO_SKIP: ReadonlySet<string> = new Set();

const argvsOf = (schema: CliSchema, skip = NO_SKIP) =>
  plan(schema, skip, DEFAULT_LIMITS).examples.map(({ argv, unconfirmed, limited }) => ({
    argv,
    unconfirmed,
    limited,
  }));

describe("the calls an example gets", () => {
  test("a read example runs as written, a write one with --dry-run, and a destructive one with --dry-run and once more as written", () => {
    expect(argvsOf(SCHEMA)).toEqual([
      { argv: ["show", "a b"], unconfirmed: undefined, limited: undefined },
      { argv: ["make", "--dry-run"], unconfirmed: undefined, limited: undefined },
      { argv: ["wipe", "--dry-run", "x"], unconfirmed: ["wipe", "x"], limited: undefined },
    ]);
    expect(plan(SCHEMA, NO_SKIP, DEFAULT_LIMITS).problems).toEqual([]);
  });

  test("a command without examples gets one bare call, with --dry-run for a write", () => {
    const schema: CliSchema = {
      ...SCHEMA,
      commands: [
        { command: "ping", effect: "read" },
        { command: "tidy up", effect: "write" },
      ],
    };
    expect(plan(schema, NO_SKIP, DEFAULT_LIMITS).examples.map((e) => e.argv)).toEqual([
      ["ping"],
      ["tidy", "up", "--dry-run"],
    ]);
  });

  test("a command in skip gets no call", () => {
    expect(plan(SCHEMA, new Set(["make"]), DEFAULT_LIMITS).examples.map((e) => e.argv)).toEqual([
      ["show", "a b"],
      ["wipe", "--dry-run", "x"],
    ]);
  });

  test("the flags the testkit adds go right after the command path, so no example word takes them as its value", () => {
    const wipe = {
      ...WIPE,
      examples: [{ line: "fake wipe x --note", argv: ["wipe", "x", "--note"] }],
    };
    expect(
      plan({ ...SCHEMA, commands: [wipe] }, NO_SKIP, DEFAULT_LIMITS).examples.map((e) => e.argv),
    ).toEqual([["wipe", "--dry-run", "x", "--note"]]);
  });

  test("a read example gets the closed-pipe calls and a write or destructive one does not", () => {
    expect(plan(SCHEMA, NO_SKIP, DEFAULT_LIMITS).examples.map((e) => [e.argv[0], e.read])).toEqual([
      ["show", true],
      ["make", false],
      ["wipe", false],
    ]);
  });
});

const ITEMS: PublishedCommand = {
  command: "items",
  effect: "read",
  list: { limit: 50 },
  examples: [
    { line: "fake items --tag a", argv: ["items", "--tag", "a"] },
    { line: "fake items", argv: ["items"] },
  ],
};

describe("--limit 1", () => {
  test("only a read List Command's first example runs once more with --limit 1", () => {
    expect(argvsOf({ ...SCHEMA, commands: [ITEMS] }).map((e) => e.limited)).toEqual([
      ["items", "--limit", "1", "--tag", "a"],
      undefined,
    ]);
  });

  test("a write or destructive command never gets --limit, even when --schema marks it a list", () => {
    const listing = (command: string, effect: "write" | "destructive"): PublishedCommand => ({
      command,
      effect,
      list: { limit: 50 },
    });
    const { examples } = plan(
      { ...SCHEMA, commands: [listing("archive", "write"), listing("purge", "destructive")] },
      NO_SKIP,
      DEFAULT_LIMITS,
    );
    expect(examples.flatMap((e) => [e.argv, e.limited, e.unconfirmed]).flat()).not.toContain(
      "--limit",
    );
  });
});

const STATUS: PublishedCommand = {
  command: "status",
  effect: "read",
  job: { resume: "status" },
  examples: [{ line: "fake status d-1", argv: ["status", "d-1"] }],
};
const START: PublishedCommand = {
  command: "start",
  effect: "write",
  job: { resume: "status" },
  examples: [{ line: "fake start web", argv: ["start", "web"] }],
};

describe("jobs", () => {
  test("every Job Command call gets --wait 0 right after its path and the job deadline", () => {
    const { examples } = plan(
      { ...SCHEMA, commands: [STATUS, START, SHOW] },
      NO_SKIP,
      DEFAULT_LIMITS,
    );
    expect(examples.map((e) => [e.argv, e.deadline])).toEqual([
      [["status", "--wait", "0", "d-1"], { check: "job-wait", ms: 40_000 }],
      [["start", "--dry-run", "--wait", "0", "web"], { check: "job-wait", ms: 40_000 }],
      [["show", "a b"], { check: "deadline", ms: 10_000 }],
    ]);
  });

  test.each([
    [
      ["items", "--limit", "2", "--tag", "a"],
      ["items", "--limit", "1", "--tag", "a"],
      ["status", "--wait", "1", "d-1", "--wait=5"],
      ["status", "--wait", "0", "d-1"],
    ],
    [
      ["items", "--limit=2", "--", "--limit", "3"],
      ["items", "--limit", "1", "--", "--limit", "3"],
      ["status", "d-1", "--", "--wait", "1"],
      ["status", "--wait", "0", "d-1", "--", "--wait", "1"],
    ],
  ])(
    "an example's own --limit and --wait give way to the testkit's, before -- only: %j",
    (items, limited, status, waiting) => {
      const schema: CliSchema = {
        ...SCHEMA,
        commands: [
          { ...ITEMS, examples: [{ line: "fake items", argv: items }] },
          { ...STATUS, examples: [{ line: "fake status", argv: status }] },
        ],
      };
      expect(argvsOf(schema)).toEqual([
        { argv: items, unconfirmed: undefined, limited },
        { argv: waiting, unconfirmed: undefined, limited: undefined },
      ]);
    },
  );
});

const withExamples = (command: PublishedCommand, examples: PublishedExample[]): CliSchema => ({
  ...SCHEMA,
  commands: SCHEMA.commands.map((c) => (c.command === command.command ? { ...c, examples } : c)),
});

describe("problems", () => {
  test("an example whose argv runs another command is a schema problem and never runs", () => {
    const { examples, problems } = plan(
      withExamples(SHOW, [{ line: "fake show 'a b'", argv: ["make"] }]),
      new Set(["make"]),
      DEFAULT_LIMITS,
    );
    expect(problems).toEqual([
      {
        check: "schema",
        argv: ["make"],
        expected: "an example of show whose argv runs show",
        actual: "fake show 'a b', whose argv runs make",
      },
    ]);
    expect(examples.map((e) => e.argv)).toEqual([["wipe", "--dry-run", "x"]]);
  });

  test("an example whose argv runs a longer command is a schema problem, even when that command is skipped", () => {
    const schema: CliSchema = {
      ...SCHEMA,
      commands: [
        {
          command: "item",
          effect: "read",
          examples: [{ line: "fake item delete", argv: ["item", "delete"] }],
        },
        { command: "item delete", effect: "write" },
      ],
    };
    const { examples, problems } = plan(schema, new Set(["item delete"]), DEFAULT_LIMITS);
    expect(problems).toEqual([
      {
        check: "schema",
        argv: ["item", "delete"],
        expected: "an example of item whose argv runs item",
        actual: "fake item delete, whose argv runs item delete",
      },
    ]);
    expect(examples).toEqual([]);
  });

  test("a write or destructive example that carries --dry-run before -- is a schema problem and never runs", () => {
    const turnsOff = [
      { line: "fake make --dry-run=false", argv: ["make", "--dry-run=false"] },
      { line: "fake make --no-dry-run", argv: ["make", "--no-dry-run"] },
      { line: "fake make --dry-run false", argv: ["make", "--dry-run", "false"] },
    ];
    const afterEnd = { line: "fake make x -- --dry-run", argv: ["make", "x", "--", "--dry-run"] };
    const wipe = { line: "fake wipe --no-dry-run x", argv: ["wipe", "--no-dry-run", "x"] };
    const schema: CliSchema = {
      ...SCHEMA,
      commands: [
        { ...MAKE, examples: [...turnsOff, afterEnd] },
        { ...WIPE, examples: [wipe] },
      ],
    };
    const { examples, problems } = plan(schema, NO_SKIP, DEFAULT_LIMITS);
    expect(problems).toEqual(
      [...turnsOff, wipe].map(({ line, argv }) => ({
        check: "schema",
        argv,
        expected: `an example of ${argv[0]} without --dry-run, which the testkit adds`,
        actual: line,
      })),
    );
    expect(examples.map((e) => e.argv)).toEqual([["make", "--dry-run", "x", "--", "--dry-run"]]);
  });

  test("a destructive example that carries --confirm before -- fails destructive-guard and never runs", () => {
    const confirming = [
      { line: "fake wipe x --confirm x", argv: ["wipe", "x", "--confirm", "x"] },
      { line: "fake wipe x --confirm=x", argv: ["wipe", "x", "--confirm=x"] },
      { line: "fake wipe --name --confirm", argv: ["wipe", "--name", "--confirm"] },
    ];
    const afterEnd = { line: "fake wipe -- --confirm", argv: ["wipe", "--", "--confirm"] };
    const { examples, problems } = plan(
      withExamples(WIPE, [...confirming, afterEnd]),
      NO_SKIP,
      DEFAULT_LIMITS,
    );
    expect(problems).toEqual(
      confirming.map(({ line, argv }) => ({
        check: "destructive-guard",
        argv,
        expected: "a destructive example without --confirm",
        actual: line,
      })),
    );
    expect(
      examples.filter((e) => e.argv[0] === "wipe").map((e) => [e.argv, e.unconfirmed]),
    ).toEqual([
      [
        ["wipe", "--dry-run", "--", "--confirm"],
        ["wipe", "--", "--confirm"],
      ],
    ]);
  });
});

describe("usage calls", () => {
  test("the unknown command and unknown flag name no command or global flag in --schema", () => {
    const [[word = ""] = [], [flag = ""] = []] = usageArgvs();
    const schema: CliSchema = {
      ...SCHEMA,
      globalFlags: { [flag]: "Taken." },
      commands: [...SCHEMA.commands, { command: `${word} sub`, effect: "read" }],
    };
    const usage = plan(schema, NO_SKIP, DEFAULT_LIMITS).usage.flat();
    expect(usage).toHaveLength(2);
    expect(usage).not.toContain(word);
    expect(usage).not.toContain(flag);
    expect(usage.filter((w) => w.startsWith("--"))).toHaveLength(1);
  });
});

describe("reading --schema", () => {
  test.each([
    ["text", "Usage: fake <command>"],
    ["JSON of another shape", JSON.stringify({ commands: "none" })],
    ["nothing", ""],
  ])("--schema printing %s is not agentcli-shaped", (_, text) => {
    expect(cliSchemaOf(text)).toBeUndefined();
  });

  test("an agentcli --schema parses to its errors and commands", () => {
    expect(cliSchemaOf(JSON.stringify({ name: "fake", ...SCHEMA }))).toEqual(SCHEMA);
  });
});
