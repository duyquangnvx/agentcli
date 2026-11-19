import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "vitest";
import { checkConformance } from "../src/index.ts";
import { check, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

interface ExampleArgv {
  readonly line: string;
  readonly argv: string[];
}

const withExamples = (examples: Readonly<Record<string, readonly ExampleArgv[]>>) => ({
  ...SCHEMA,
  commands: SCHEMA.commands.map((c) => ({ ...c, examples: examples[c.command] ?? c.examples })),
});

test(
  "a write or destructive example that carries --dry-run is reported by schema and never run",
  async ({ at }) => {
    const turnsOff = [
      { line: "fake make --dry-run=false", argv: ["make", "--dry-run=false"] },
      { line: "fake make --no-dry-run", argv: ["make", "--no-dry-run"] },
      { line: "fake make --dry-run false", argv: ["make", "--dry-run", "false"] },
    ];
    const wipe = { line: "fake wipe --no-dry-run x", argv: ["wipe", "--no-dry-run", "x"] };
    const afterEnd = { line: "fake make x -- --dry-run", argv: ["make", "x", "--", "--dry-run"] };
    const { failures } = await check(at, 'out("{}")', {
      schema: withExamples({ make: [...turnsOff, afterEnd], wipe: [wipe] }),
    });
    expect(failures).toEqual(
      [...turnsOff, wipe].map(({ line, argv }) => ({
        check: "schema",
        argv,
        expected: `an example of ${argv[0]} without --dry-run, which the testkit adds`,
        actual: line,
      })),
    );
    const written = (await at.calls()).filter((c) => ["make", "wipe"].includes(c.argv[0] ?? ""));
    expect(new Set(written.map((c) => JSON.stringify(c.argv)))).toEqual(
      new Set([JSON.stringify(["make", "--dry-run", "x", "--", "--dry-run"])]),
    );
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
      examples: [{ line: "fake items", argv: ["items"] }],
    },
    {
      command: "status",
      description: "Show a deploy.",
      usage: "fake status <id>",
      effect: "read",
      job: { resume: "status" },
      input: { type: "object" },
      examples: [{ line: "fake status d-1", argv: ["status", "d-1"] }],
    },
  ],
};

const withListExamples = (items: string[], status: string[]) => ({
  ...LIST_SCHEMA,
  commands: [
    { ...LIST_SCHEMA.commands[0], examples: [{ line: `fake ${items.join(" ")}`, argv: items }] },
    { ...LIST_SCHEMA.commands[1], examples: [{ line: `fake ${status.join(" ")}`, argv: status }] },
  ],
});

test(
  "an example's own --limit and --wait give way to the one the testkit adds, before -- only",
  async ({ at }) => {
    const cases: [string[], string[], string[], string[]][] = [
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
    ];
    for (const [items, limited, status, waiting] of cases) {
      const { failures } = await check(at, 'out("[]")', {
        schema: withListExamples(items, status),
      });
      expect(failures).toEqual([]);
      const argvs = (await at.calls()).map((c) => JSON.stringify(c.argv));
      expect(argvs).toContain(JSON.stringify(limited));
      expect(argvs).toContain(JSON.stringify(waiting));
      expect(argvs.filter((a) => a.includes('"status"'))).not.toContain(JSON.stringify(status));
    }
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a binary found through a relative PATH in cwd runs in every call, the guard's in the temporary folder too",
  async ({ at }) => {
    const [, script = ""] = await at.fake('out("{}")');
    await mkdir(join(at.dir, "bin"));
    const bin = join(at.dir, "bin", "fake");
    await writeFile(
      bin,
      `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(script).href)});\n`,
    );
    await chmod(bin, 0o755);
    const { failures } = await checkConformance({
      command: ["fake"],
      cwd: at.dir,
      env: { PATH: `./bin:${process.env.PATH ?? ""}` },
    });
    expect(failures).toEqual([]);
    expect((await at.calls()).filter((c) => c.argv[0] === "wipe" && c.argv.length === 2)).toEqual([
      expect.objectContaining({ argv: ["wipe", "x"] }),
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a caller's PWD, OLDPWD and SHLVL reach the calls that start through /bin/sh unchanged",
  async ({ at }) => {
    const given = { PWD: "/caller/pwd", OLDPWD: "/caller/old", SHLVL: "7" };
    const dryRunLine = `if (argv[0] === "make") err(${JSON.stringify(JSON.stringify({ dryRun: { command: "fake make" } }))});`;
    const { failures } = await checkConformance({
      command: await at.fake(`${dryRunLine} out("{}");`),
      env: given,
    });
    expect(failures).toEqual([]);
    const calls = (await at.calls()).filter((c) => c.env.PWD !== undefined);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect({ PWD: c.env.PWD, OLDPWD: c.env.OLDPWD, SHLVL: c.env.SHLVL }).toEqual(given);
    }
  },
  SPAWN_TEST_MS,
);
