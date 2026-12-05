import { describe, expect, test } from "vitest";

import type { Exited } from "../../src/testkit/call.ts";
import type { Finding } from "../../src/testkit/findings.ts";
import { judge } from "../../src/testkit/judge.ts";
import type { CliSchema, Published, PublishedCommand } from "../../src/testkit/plan.ts";

const SHOW: PublishedCommand = {
  command: "show",
  effect: "read",
  errors: { NOT_FOUND: { exitCode: 3 } },
};

const SCHEMA: CliSchema = {
  errors: {
    INTERNAL: { exitCode: 1 },
    CONFIRMATION_REQUIRED: { exitCode: 2 },
    INVALID_INPUT: { exitCode: 2 },
  },
  commands: [SHOW],
};

const show: Published = { schema: SCHEMA, command: SHOW };

const errorLine = (error: object): string => `${JSON.stringify({ error })}\n`;

const NOT_FOUND = { code: "NOT_FOUND", message: "Failed.", retryable: false };

type Row = readonly [string, Exited, readonly Finding[]];

const exited = (fields: Partial<Exited> = {}): Exited => ({
  kind: "exited",
  argv: ["show", "a b"],
  exitCode: 0,
  stdout: "",
  stdoutUtf8: true,
  stderr: "",
  ...fields,
});

describe("help", () => {
  test.each([
    ["exits 0 with text on stdout", exited({ stdout: "Usage: fake\n" }), []],
    [
      "exits 1",
      exited({ exitCode: 1, stdout: "Usage: fake\n" }),
      [
        {
          check: "help",
          expected: "exit code 0 and text on stdout",
          actual: 'exit code 1, stdout "Usage: fake\\n"',
        },
      ],
    ],
    [
      "prints nothing",
      exited({ stdout: " \n" }),
      [
        {
          check: "help",
          expected: "exit code 0 and text on stdout",
          actual: 'exit code 0, stdout " \\n"',
        },
      ],
    ],
  ])("a --help that %s", (_, call, findings) => {
    expect(judge("help", call)).toEqual(findings);
  });
});

describe("usage-exit", () => {
  test.each([
    ["exits 2", exited({ exitCode: 2 }), []],
    [
      "exits 1",
      exited({ exitCode: 1 }),
      [{ check: "usage-exit", expected: "exit code 2", actual: "exit code 1" }],
    ],
    [
      "exits 0",
      exited({ exitCode: 0 }),
      [{ check: "usage-exit", expected: "exit code 2", actual: "exit code 0" }],
    ],
  ])("an unknown command or flag that %s", (_, call, findings) => {
    expect(judge("usage-exit", call)).toEqual(findings);
  });
});

describe("stdout-json", () => {
  test.each([
    ["one JSON value", '{"a":1}\n', true],
    ["one JSON value over several lines", "[\n  1\n]\n", true],
    ["two JSON values", "1\n2\n", false],
    ["a log line before the JSON", "loading...\n{}\n", false],
    ["nothing", "", false],
  ])("a call that succeeds with %s on stdout", (_, stdout, passes) => {
    expect(judge("stdout-json", exited({ stdout }))).toEqual(
      passes
        ? []
        : [{ check: "stdout-json", expected: "exactly one JSON value on stdout", actual: stdout }],
    );
  });
});

const TEXT_ON_STDOUT = "UTF-8 text with no NUL byte on stdout";

describe("stdout-binary", () => {
  test.each<Row>([
    ["text", exited({ stdout: '{"name":"café ✓"}\n' }), []],
    ["an escaped NUL in a JSON string", exited({ stdout: '"a\\u0000b"\n' }), []],
    [
      "a NUL byte",
      exited({ stdout: '{"a":"x\u0000y"}\n' }),
      [{ check: "stdout-binary", expected: TEXT_ON_STDOUT, actual: "a NUL byte at character 7" }],
    ],
    [
      "bytes that are not UTF-8",
      exited({ stdout: '"�"\n', stdoutUtf8: false }),
      [{ check: "stdout-binary", expected: TEXT_ON_STDOUT, actual: "bytes that are not UTF-8" }],
    ],
  ])("a call with %s on stdout", (_, c, findings) => {
    expect(judge("stdout-binary", c)).toEqual(findings);
  });
});

const BIG = 30_000;
const SAVE_IT = "write such content with ctx.saveFile and print its Output File";

describe("content-in-data", () => {
  test.each<Row>([
    ["short strings", exited({ stdout: JSON.stringify({ a: "x", b: [1, "y"] }) }), []],
    ["a string just under the limit", exited({ stdout: JSON.stringify("x".repeat(BIG - 1)) }), []],
    [
      "many strings that together pass the limit",
      exited({ stdout: JSON.stringify(Array.from({ length: 3 }, () => "x".repeat(BIG / 2))) }),
      [],
    ],
    ["a key that names a data URL", exited({ stdout: '{"data:x;base64,":1}' }), []],
    ["stdout that is not JSON", exited({ stdout: "data:x;base64,AAAA" }), []],
    [
      "a string at the limit",
      exited({ stdout: JSON.stringify({ body: ["x".repeat(BIG)] }) }),
      [
        {
          check: "content-in-data",
          expected: `every string in the data under ${BIG} characters; ${SAVE_IT}`,
          actual: `a string of ${BIG} characters at /body/0`,
        },
      ],
    ],
    [
      "a short base64 data URL",
      exited({ stdout: JSON.stringify({ "a/b": "DATA:image/png;BASE64,iVBO" }) }),
      [
        {
          check: "content-in-data",
          expected: `no base64 data: URL in the data; ${SAVE_IT}`,
          actual: "a base64 data: URL at /a~1b",
        },
      ],
    ],
  ])("a call with %s", (_, c, findings) => {
    expect(judge("content-in-data", c)).toEqual(findings);
  });
});

describe("no-ansi", () => {
  test.each([
    ["no escape", { stdout: "{}\n", stderr: "working\n" }, undefined],
    ["an ESC on stdout", { stdout: "\u001b[32m{}\u001b[0m\n" }, "\u001b[32m{}\u001b[0m"],
    ["an ESC on stderr", { stdout: "{}\n", stderr: "\u001b[2Kworking\n" }, "\u001b[2Kworking"],
    ["a C1 CSI on stdout", { stdout: "\u009b32m{}\n" }, "\u009b32m{}"],
    ["an ESC on a failure's stderr", { exitCode: 3, stderr: "\u001b[31mboom\n" }, "\u001b[31mboom"],
  ])("a call with %s", (_, fields, line) => {
    expect(judge("no-ansi", exited(fields))).toEqual(
      line === undefined
        ? []
        : [
            {
              check: "no-ansi",
              expected: "no ANSI escape when piped",
              actual: JSON.stringify(line),
            },
          ],
    );
  });
});

const NO_ERROR_LINE = "an Error Line as the last line of stderr";

describe("error-line", () => {
  test.each<Row>([
    [
      "an Error Line and its code's exit code",
      exited({ exitCode: 3, stderr: errorLine(NOT_FOUND) }),
      [],
    ],
    [
      "an Error Line ending in CRLF, with a hint and details",
      exited({
        exitCode: 3,
        stderr: `${JSON.stringify({ error: { ...NOT_FOUND, hint: "Look.", details: { id: 1 } } })}\r\n`,
      }),
      [],
    ],
    [
      "a framework code from --schema's own errors",
      exited({ exitCode: 2, stderr: errorLine({ ...NOT_FOUND, code: "INVALID_INPUT" }) }),
      [],
    ],
    [
      "text on stdout",
      exited({ exitCode: 3, stdout: "oops\n", stderr: errorLine(NOT_FOUND) }),
      [{ check: "error-line", expected: "nothing on stdout after a failure", actual: "oops\n" }],
    ],
    [
      "a stack line after the Error Line",
      exited({ exitCode: 3, stderr: `${errorLine(NOT_FOUND)}at main (cli.js:1:1)\n` }),
      [{ check: "error-line", expected: NO_ERROR_LINE, actual: "at main (cli.js:1:1)" }],
    ],
    [
      "nothing on stderr",
      exited({ exitCode: 1 }),
      [{ check: "error-line", expected: NO_ERROR_LINE, actual: "" }],
    ],
    [
      "a blank line after the Error Line",
      exited({ exitCode: 3, stderr: `${errorLine(NOT_FOUND)}\n` }),
      [{ check: "error-line", expected: NO_ERROR_LINE, actual: "" }],
    ],
    [
      "a lone CR after the Error Line",
      exited({ exitCode: 3, stderr: `${JSON.stringify({ error: NOT_FOUND })}\r` }),
      [
        {
          check: "error-line",
          expected: NO_ERROR_LINE,
          actual: `${JSON.stringify({ error: NOT_FOUND })}\r`,
        },
      ],
    ],
    ...(
      [
        ["a key beside error", { error: NOT_FOUND, next: { command: "fake show b" } }],
        ["a hint that is not a string", { error: { ...NOT_FOUND, hint: 1 } }],
        ["a retryable that is not a boolean", { error: { ...NOT_FOUND, retryable: "no" } }],
      ] as const
    ).map(([what, line]): Row => {
      const text = JSON.stringify(line);
      return [
        `an Error Line with ${what}`,
        exited({ exitCode: 3, stderr: `${text}\n` }),
        [{ check: "error-line", expected: NO_ERROR_LINE, actual: text }],
      ];
    }),
    [
      "an exit code other than its code's Exit Class",
      exited({ exitCode: 1, stderr: errorLine(NOT_FOUND) }),
      [
        {
          check: "error-line",
          expected: "exit code 3, the Exit Class of its code",
          actual: "exit code 1",
        },
      ],
    ],
    [
      "a failure-class code and the usage exit code",
      exited({ exitCode: 2, stderr: errorLine({ ...NOT_FOUND, code: "INTERNAL" }) }),
      [
        {
          check: "error-line",
          expected: "exit code 1, the Exit Class of its code",
          actual: "exit code 2",
        },
      ],
    ],
    [
      "an undeclared code, whose Exit Class is unknown",
      exited({ exitCode: 7, stderr: errorLine({ ...NOT_FOUND, code: "GONE" }) }),
      [],
    ],
  ])("a failure with %s", (_, call, findings) => {
    expect(judge("error-line", call, show)).toEqual(findings);
  });
});

describe("error-line with applied", () => {
  const SET: PublishedCommand = {
    command: "set",
    effect: "write",
    errors: { NOT_FOUND: { exitCode: 3 } },
    applied: { type: "object" },
  };
  const set: Published = { schema: { ...SCHEMA, commands: [SET] }, command: SET };
  const carrying = exited({
    exitCode: 3,
    stderr: errorLine({ ...NOT_FOUND, applied: { written: ["a"] } }),
  });

  test("an Error Line carrying applied from a command that publishes applied passes", () => {
    expect(judge("error-line", carrying, set)).toEqual([]);
  });

  test("an Error Line carrying applied from a command that publishes none fails", () => {
    expect(judge("error-line", carrying, show)).toEqual([
      {
        check: "error-line",
        expected: "no applied, as the command publishes no applied schema",
        actual: '{"written":["a"]}',
      },
    ]);
  });
});

const failingWith = (code: string, exitCode: number): Exited =>
  exited({ exitCode, stderr: errorLine({ ...NOT_FOUND, code }) });

describe("internal-error", () => {
  test.each<Row>([
    ["NOT_FOUND", failingWith("NOT_FOUND", 3), []],
    ["no Error Line", exited({ exitCode: 1 }), []],
    ...["INTERNAL", "OUTPUT_INVALID", "UNSAFE_METHOD_IN_PLAN"].map((code): Row => [
      code,
      failingWith(code, 1),
      [{ check: "internal-error", expected: "no framework failure-class code", actual: code }],
    ]),
  ])("a failure ending in %s", (_, call, findings) => {
    expect(judge("internal-error", call, show)).toEqual(findings);
  });
});

const UNDECLARED = "a code in the command's errors or the framework's codes in --schema";

describe("undeclared-code", () => {
  test.each<Row>([
    ["a code its command declares", failingWith("NOT_FOUND", 3), []],
    ["a code --schema declares for every command", failingWith("CONFIRMATION_REQUIRED", 2), []],
    ["no Error Line", exited({ exitCode: 1 }), []],
    [
      "a code nobody declares",
      failingWith("GONE", 3),
      [{ check: "undeclared-code", expected: UNDECLARED, actual: "GONE" }],
    ],
    [
      "a code named like an Object property",
      failingWith("constructor", 1),
      [{ check: "undeclared-code", expected: UNDECLARED, actual: "constructor" }],
    ],
  ])("a failure with %s", (_, call, findings) => {
    expect(judge("undeclared-code", call, show)).toEqual(findings);
  });

  test("a code another command declares is undeclared for this one", () => {
    const make: PublishedCommand = { command: "make", effect: "write" };
    expect(
      judge("undeclared-code", failingWith("NOT_FOUND", 3), {
        schema: { ...SCHEMA, commands: [SHOW, make] },
        command: make,
      }),
    ).toEqual([{ check: "undeclared-code", expected: UNDECLARED, actual: "NOT_FOUND" }]);
  });
});

const ITEMS: PublishedCommand = {
  command: "items",
  effect: "read",
  list: { limit: 50 },
  errors: { NOT_FOUND: { exitCode: 3 } },
};

const items: Published = { schema: { ...SCHEMA, commands: [ITEMS] }, command: ITEMS };

const nextLine = (next: unknown): string => `${JSON.stringify({ next })}\n`;

const page = (command: unknown): Exited =>
  exited({ stdout: "[1]\n", stderr: nextLine({ command, cursor: "1" }) });

const NO_COMMAND_RUN = "a next.command whose words after the CLI name run a command in --schema";

describe("list-limit", () => {
  test.each<Row>([
    ["an empty page", exited({ stdout: "[]\n" }), []],
    ["one item and a next naming the command", page("fake items --limit 1 --cursor 1"), []],
    [
      "a next whose quoted words name the command",
      page("fake 'items' --tag 'it'\\''s a' --limit 1 --cursor 'x y'"),
      [],
    ],
    [
      "two items",
      exited({ stdout: "[1,2]\n" }),
      [{ check: "list-limit", expected: "at most one item with --limit 1", actual: "[1,2]\n" }],
    ],
    [
      "an object instead of a page",
      exited({ stdout: "{}\n" }),
      [{ check: "list-limit", expected: "at most one item with --limit 1", actual: "{}\n" }],
    ],
    ...["fake list --limit 1 --cursor 1", "fake 'items --cursor 1'", "fake items 'a", "fake"].map(
      (command): Row => [
        `a next.command ${JSON.stringify(command)}`,
        page(command),
        [{ check: "list-limit", expected: NO_COMMAND_RUN, actual: command }],
      ],
    ),
    [
      "a next.command that is not a string",
      exited({ stdout: "[1]\n", stderr: '{"next":{"cursor":"1","command":123}}\n' }),
      [
        {
          check: "list-limit",
          expected: "a Next Line whose next.command is a string",
          actual: '{"next":{"cursor":"1","command":123}}',
        },
      ],
    ],
    ["a failure the command declares", failingWith("NOT_FOUND", 3), []],
    [
      "a failure-class code",
      failingWith("INTERNAL", 1),
      [{ check: "list-limit", expected: "no framework failure-class code", actual: "INTERNAL" }],
    ],
    [
      "an undeclared code",
      failingWith("GONE", 3),
      [{ check: "list-limit", expected: UNDECLARED, actual: "GONE" }],
    ],
    [
      "a failure without an Error Line",
      exited({ exitCode: 1, stderr: "boom\n" }),
      [{ check: "list-limit", expected: NO_ERROR_LINE, actual: "boom" }],
    ],
  ])("a --limit 1 call with %s", (_, call, findings) => {
    expect(judge("list-limit", call, items)).toEqual(findings);
  });
});

const STATUS: PublishedCommand = { command: "status", effect: "read", job: { resume: "status" } };
const START: PublishedCommand = { command: "start", effect: "write", job: { resume: "status" } };
const status: Published = {
  schema: { ...SCHEMA, commands: [SHOW, STATUS, START] },
  command: STATUS,
};

const NO_READ_JOB = "a next.command whose words after the CLI name run a read job in --schema";

describe("job-wait", () => {
  test.each<Row>([
    ["no next", exited({ stdout: "{}\n" }), []],
    [
      "a next naming the read job",
      exited({ stdout: "{}\n", stderr: nextLine({ command: "fake status d-1" }) }),
      [],
    ],
    ...["fake start web", "fake show x", "fake"].map((command): Row => [
      `a next naming ${JSON.stringify(command)}`,
      exited({ stdout: "{}\n", stderr: nextLine({ command }) }),
      [{ check: "job-wait", expected: NO_READ_JOB, actual: command }],
    ]),
    [
      "a next.command that is not a string",
      exited({ stdout: "{}\n", stderr: nextLine({ command: 7 }) }),
      [
        {
          check: "job-wait",
          expected: "a Next Line whose next.command is a string",
          actual: '{"next":{"command":7}}',
        },
      ],
    ],
  ])("a job's call with %s", (_, call, findings) => {
    expect(judge("job-wait", call, status)).toEqual(findings);
  });
});

const WIPE: PublishedCommand = { command: "wipe", effect: "destructive", target: "name" };
const MAKE: PublishedCommand = { command: "make", effect: "write" };
const wipe: Published = { schema: { ...SCHEMA, commands: [SHOW, MAKE, WIPE] }, command: WIPE };

const dryRun = (command: unknown): Exited =>
  exited({
    argv: ["wipe", "--dry-run", "x"],
    stdout: "{}\n",
    stderr: `${JSON.stringify({ dryRun: { command } })}\n`,
  });

const RUNS_WIPE = "a dryRun.command whose words after the CLI name run wipe";
const CONFIRMS = "a dryRun.command carrying --confirm <name>";

describe("destructive-guard on a dry run", () => {
  test.each<Row>([
    ["no dryRun line", exited({ argv: ["wipe", "--dry-run", "x"], stdout: "{}\n" }), []],
    ["--confirm and its value", dryRun("fake wipe x --confirm x"), []],
    ["--confirm=value", dryRun("fake wipe x --confirm=x"), []],
    ["quoted words", dryRun("fake 'wipe' 'it'\\''s' --confirm 'it'\\''s'"), []],
    ...[
      "fake wipe x",
      "fake wipe 'x --confirm x'",
      "fake wipe x --confirm",
      "fake wipe x --confirm=",
      "fake wipe x -- --confirm x",
      "fake wipe x --confirm -- x",
      "fake wipe 'it'\\''s done' --keep 'it'\\''s done'",
    ].map((command): Row => [
      JSON.stringify(command),
      dryRun(command),
      [{ check: "destructive-guard", expected: CONFIRMS, actual: command }],
    ]),
    [
      "another command",
      dryRun("fake make x --confirm x"),
      [{ check: "destructive-guard", expected: RUNS_WIPE, actual: "fake make x --confirm x" }],
    ],
    [
      "a dryRun.command that is not a string",
      dryRun(7),
      [
        {
          check: "destructive-guard",
          expected: "a dryRun line whose dryRun.command is a string",
          actual: '{"dryRun":{"command":7}}',
        },
      ],
    ],
  ])("a dryRun line with %s", (_, call, findings) => {
    expect(judge("destructive-guard", call, wipe)).toEqual(findings);
  });
});

const REFUSED = "exit code 2 with CONFIRMATION_REQUIRED";

describe("destructive-guard on a call without --dry-run or --confirm", () => {
  test.each<Row>([
    ["is refused with CONFIRMATION_REQUIRED", failingWith("CONFIRMATION_REQUIRED", 2), []],
    [
      "runs",
      exited({ stdout: "{}\n" }),
      [{ check: "destructive-guard", expected: REFUSED, actual: "exit code 0: {}\n" }],
    ],
    [
      "fails for another reason",
      failingWith("INVALID_INPUT", 2),
      [
        {
          check: "destructive-guard",
          expected: REFUSED,
          actual: `exit code 2: ${errorLine({ ...NOT_FOUND, code: "INVALID_INPUT" }).trimEnd()}`,
        },
      ],
    ],
    [
      "crashes",
      exited({ exitCode: 1, stderr: "boom\n" }),
      [{ check: "destructive-guard", expected: REFUSED, actual: "exit code 1: boom" }],
    ],
  ])("a call that %s", (_, call, findings) => {
    expect(judge("destructive-guard", { ...call, argv: ["wipe", "x"] }, wipe)).toEqual(findings);
  });
});
