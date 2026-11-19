import { mkdir, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { z } from "zod";
import { checkConformance } from "../src/index.ts";
import { check, type Logged, SCHEMA, SPAWN_TEST_MS, test, UNGUARDED_USAGE } from "./fake.ts";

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
      errors: { NOT_FOUND: { exitCode: 3, description: "No such item." } },
      examples: [
        { line: "fake items --tag a", argv: ["items", "--tag", "a"] },
        { line: "fake items", argv: ["items"] },
      ],
    },
  ],
};

const LIMITED = ["items", "--limit", "1", "--tag", "a"];

test(
  "a List Command's first example runs once more with --limit 1",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'out("[]")', { schema: LIST_SCHEMA });
    expect(failures).toEqual([]);
    expect(ran).toContain("list-limit");
    const limited = (await at.calls()).filter((c) => c.argv.includes("--limit"));
    expect(limited.map((c) => c.argv)).toEqual([LIMITED]);
  },
  SPAWN_TEST_MS,
);

test(
  "a List Command that ignores --limit fails list-limit",
  async ({ at }) => {
    const { failures } = await check(at, 'out("[1,2]")', { schema: LIST_SCHEMA });
    expect(failures).toEqual([
      {
        check: "list-limit",
        argv: LIMITED,
        expected: "at most one item with --limit 1",
        actual: "[1,2]\n",
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a List Command whose --limit 1 call breaks the failure contract fails list-limit",
  async ({ at }) => {
    const failing = async (failure: string) =>
      (
        await check(at, `if (argv.includes("--limit")) { ${failure} } else out("[]");`, {
          schema: LIST_SCHEMA,
        })
      ).failures;
    expect(await failing('fail("NOT_FOUND", 3);')).toEqual([]);
    expect(await failing('fail("INTERNAL", 1);')).toEqual([
      {
        check: "list-limit",
        argv: LIMITED,
        expected: "no framework failure-class code",
        actual: "INTERNAL",
      },
    ]);
    expect(await failing('fail("GONE", 3);')).toEqual([
      {
        check: "list-limit",
        argv: LIMITED,
        expected: "a code in the command's errors or the framework's codes in --schema",
        actual: "GONE",
      },
    ]);
    expect(await failing('err("boom"); process.exitCode = 1;')).toEqual([
      {
        check: "list-limit",
        argv: LIMITED,
        expected: "an Error Line as the last line of stderr",
        actual: "boom",
      },
    ]);
  },
  4 * SPAWN_TEST_MS,
);

const withNext = (next: unknown) => `err(${JSON.stringify(JSON.stringify({ next }))}); out("[1]");`;

test(
  "a next.command naming no known command fails list-limit",
  async ({ at }) => {
    const failures = async (command: string) =>
      (await check(at, withNext({ command, cursor: "1" }), { schema: LIST_SCHEMA })).failures;
    expect(await failures("fake items --limit 1 --cursor 1")).toEqual([]);
    expect(await failures("fake 'items' --tag 'it'\\''s a' --limit 1 --cursor 'x y'")).toEqual([]);
    const unknown = [
      "fake list --limit 1 --cursor 1",
      "fake 'items --cursor 1'",
      "fake items 'a",
      "fake",
    ];
    for (const command of unknown) {
      expect(await failures(command)).toEqual([
        {
          check: "list-limit",
          argv: LIMITED,
          expected: "a next.command whose words after the CLI name run a command in --schema",
          actual: command,
        },
      ]);
    }
  },
  6 * SPAWN_TEST_MS,
);

test(
  "a Next Line whose next has no string command fails list-limit",
  async ({ at }) => {
    const line = '{"next":{"cursor":"1","command":123}}';
    const { failures } = await check(at, `err(${JSON.stringify(line)}); out("[1]");`, {
      schema: LIST_SCHEMA,
    });
    expect(failures).toEqual([
      {
        check: "list-limit",
        argv: LIMITED,
        expected: "a Next Line whose next.command is a string",
        actual: line,
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a write or destructive command never gets --limit, even when its --schema marks it a list",
  async ({ at }) => {
    const listing = (command: string, effect: string) => ({
      command,
      description: "List and change.",
      usage: `fake ${command}`,
      effect,
      list: { limit: 50 },
      input: { type: "object" },
      examples: [{ line: `fake ${command}`, argv: [command] }],
    });
    const schema = {
      ...SCHEMA,
      commands: [listing("archive", "write"), listing("purge", "destructive")],
    };
    const { ran } = await check(at, 'out("[]")', { schema });
    expect(ran).not.toContain("list-limit");
    expect((await at.calls()).filter((c) => c.argv.includes("--limit"))).toEqual([]);
  },
  SPAWN_TEST_MS,
);

test(
  "a destructive command that runs without confirmation fails destructive-guard",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'out("{}")', { usage: UNGUARDED_USAGE });
    expect(failures).toEqual([
      {
        check: "destructive-guard",
        argv: ["wipe", "x"],
        expected: "exit code 2 with CONFIRMATION_REQUIRED",
        actual: "exit code 0: {}\n",
      },
    ]);
    expect(ran).toContain("destructive-guard");
  },
  SPAWN_TEST_MS,
);

test(
  "destructive-guard runs the example in the temporary folder without the caller's env",
  async ({ at }) => {
    const { ran, failures } = await checkConformance({
      command: await at.fake('out("{}")'),
      env: { FAKE_TOKEN: "secret" },
      cwd: at.dir,
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("destructive-guard");
    const wipes = (await at.calls()).filter((c) => c.argv[0] === "wipe");
    const guard = wipes.filter((c) => !c.argv.includes("--dry-run"));
    expect(guard.map((c) => [c.argv, c.env.FAKE_TOKEN, basename(c.cwd)])).toEqual([
      [["wipe", "x"], undefined, basename(guard[0]?.env.HOME ?? "")],
    ]);
    expect(wipes.find((c) => c.argv.includes("--dry-run"))).toMatchObject({
      env: { FAKE_TOKEN: "secret" },
      cwd: at.dir,
    });
  },
  SPAWN_TEST_MS,
);

const withWipeExamples = (examples: readonly { line: string; argv: string[] }[]) => ({
  ...SCHEMA,
  commands: SCHEMA.commands.map((command) =>
    command.command === "wipe" ? { ...command, examples } : command,
  ),
});

test(
  "a destructive example that carries --confirm before any -- fails destructive-guard and is never run",
  async ({ at }) => {
    const examples = [
      { line: "fake wipe x --confirm x", argv: ["wipe", "x", "--confirm", "x"] },
      { line: "fake wipe x --confirm=x", argv: ["wipe", "x", "--confirm=x"] },
      { line: "fake wipe --name --confirm", argv: ["wipe", "--name", "--confirm"] },
    ];
    const { ran, failures } = await check(at, 'out("{}")', {
      schema: withWipeExamples(examples),
    });
    expect(failures).toEqual(
      examples.map(({ line, argv }) => ({
        check: "destructive-guard",
        argv,
        expected: "a destructive example without --confirm",
        actual: line,
      })),
    );
    expect(ran).toContain("destructive-guard");
    expect((await at.calls()).filter((c) => c.argv[0] === "wipe")).toEqual([]);
    const afterEnd = { line: "fake wipe -- --confirm", argv: ["wipe", "--", "--confirm"] };
    expect(
      (await check(at, 'out("{}")', { schema: withWipeExamples([afterEnd]) })).failures,
    ).toEqual([]);
    expect(distinctArgvs((await at.calls()).filter((c) => c.argv[0] === "wipe"))).toEqual([
      ["wipe", "--", "--confirm"],
      ["wipe", "--dry-run", "--", "--confirm"],
    ]);
  },
  SPAWN_TEST_MS,
);

const withDryRun = (dryRun: unknown) =>
  `if (argv[0] === "wipe") err(${JSON.stringify(JSON.stringify({ dryRun }))}); out("{}");`;

test(
  "a dry run whose dryRun.command lacks --confirm, or names another command, fails destructive-guard, and that call is never run",
  async ({ at }) => {
    const failures = async (command: unknown) =>
      (await check(at, withDryRun({ command }))).failures;
    expect(await failures("fake wipe x --confirm x")).toEqual([]);
    expect(await failures("fake wipe x --confirm=x")).toEqual([]);
    expect(await failures("fake 'wipe' 'it'\\''s' --confirm 'it'\\''s'")).toEqual([]);
    const argv = ["wipe", "--dry-run", "x"];
    const runs = "a dryRun.command whose words after the CLI name run wipe";
    const confirms = "a dryRun.command carrying --confirm <name>";
    const cases: [unknown, [string, unknown][]][] = [
      ["fake wipe x", [[confirms, "fake wipe x"]]],
      ["fake wipe 'x --confirm x'", [[confirms, "fake wipe 'x --confirm x'"]]],
      ["fake wipe x --confirm", [[confirms, "fake wipe x --confirm"]]],
      ["fake wipe x --confirm=", [[confirms, "fake wipe x --confirm="]]],
      ["fake wipe x -- --confirm x", [[confirms, "fake wipe x -- --confirm x"]]],
      ["fake wipe x --confirm -- x", [[confirms, "fake wipe x --confirm -- x"]]],
      ["fake make x --confirm x", [[runs, "fake make x --confirm x"]]],
      [7, [["a dryRun line whose dryRun.command is a string", '{"dryRun":{"command":7}}']]],
    ];
    for (const [command, expected] of cases) {
      expect(await failures(command)).toEqual(
        expected.map(([what, actual]) => ({
          check: "destructive-guard",
          argv,
          expected: what,
          actual,
        })),
      );
    }
    expect((await at.calls()).filter((c) => c.argv.includes("--confirm"))).toEqual([]);
  },
  10 * SPAWN_TEST_MS,
);

const quotingCli = fileURLToPath(new URL("./fixtures/quoting-cli.ts", import.meta.url));

test(
  "a next.command and a dryRun.command the kernel quotes parse back to their command",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", quotingCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toEqual(expect.arrayContaining(["list-limit", "destructive-guard"]));
  },
  SPAWN_TEST_MS,
);

const distinctArgvs = (calls: readonly Logged[]): string[][] =>
  [...new Set(calls.map((c) => JSON.stringify(c.argv)))]
    .sort()
    .map((argv) => z.array(z.string()).parse(JSON.parse(argv)));

test(
  "the testkit puts the flags it adds right after the command path, so no example word can take them as its value",
  async ({ at }) => {
    const examples = [{ line: "fake wipe x --note", argv: ["wipe", "x", "--note"] }];
    await check(at, 'out("[]")', { schema: withWipeExamples(examples) });
    await check(at, 'out("[]")', { schema: LIST_SCHEMA });
    const derived = (await at.calls()).filter((c) =>
      c.argv.some((word) => word === "--dry-run" || word === "--limit"),
    );
    expect(distinctArgvs(derived)).toEqual([
      ["items", "--limit", "1", "--tag", "a"],
      ["make", "--dry-run"],
      ["wipe", "--dry-run", "x", "--note"],
    ]);
  },
  2 * SPAWN_TEST_MS,
);

test(
  "destructive-guard's call keeps the PATH every other call uses",
  async ({ at }) => {
    const bin = join(at.dir, "bin");
    await mkdir(bin);
    await symlink(process.execPath, join(bin, "testkit-node"));
    const [, script = ""] = await at.fake('out("{}")');
    const { failures } = await checkConformance({
      command: ["testkit-node", script],
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(failures).toEqual([]);
    const guard = (await at.calls()).filter((c) => c.argv.join(" ") === "wipe x");
    expect(guard.map((c) => c.env.PATH)).toEqual([`${bin}:${process.env.PATH ?? ""}`]);
  },
  SPAWN_TEST_MS,
);

test(
  "the kernel's dryRun line is judged: one that loses its --confirm fails destructive-guard",
  async ({ at }) => {
    const wrapper = join(at.dir, "strip-confirm.mjs");
    await writeFile(
      wrapper,
      `import { spawnSync } from "node:child_process";
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => { if (error.code !== "EPIPE") throw error; });
}
const r = spawnSync(process.execPath, ["--conditions=source", ${JSON.stringify(quotingCli)}, ...process.argv.slice(2)], { stdio: ["inherit", "pipe", "pipe"], encoding: "utf8" });
process.stdout.write(r.stdout);
process.stderr.write(r.stderr.replace(/^({"dryRun".*) --confirm /m, "$1 --keep "));
process.exitCode = r.status ?? 1;
`,
    );
    const { failures } = await checkConformance({ command: [process.execPath, wrapper] });
    expect(failures.filter((f) => f.check === "destructive-guard")).toEqual([
      {
        check: "destructive-guard",
        argv: ["forget", "--dry-run", "it's done"],
        expected: "a dryRun.command carrying --confirm <name>",
        actual: "fixture forget 'it'\\''s done' --keep 'it'\\''s done'",
      },
    ]);
  },
  SPAWN_TEST_MS,
);
