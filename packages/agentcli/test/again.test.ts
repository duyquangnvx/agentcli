import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const Sign = z.object({ state: z.enum(["pending", "done"]), code: z.string() });

/** A write command that is still waiting on its first call and done on the next. */
function signIn() {
  let calls = 0;
  const login = defineCommand({
    description: "Sign in.",
    input: z.object({
      scope: z.string().describe("What to ask for"),
      label: z.string().optional().describe("A name for the session"),
    }),
    output: Sign,
    positionals: ["scope"],
    effect: "write",
    plan: ({ scope }) => ({ scope }),
    apply: ({ scope }, ctx) => {
      calls += 1;
      return calls === 1
        ? ctx.again({ state: "pending", code: scope })
        : { state: "done" as const, code: scope };
    },
  });
  return createCli({ name: "x", version: "1.0.0", commands: { auth: { login } } });
}

test("a write command's apply returning ctx.again exits 0 with its output and the same call as next", async () => {
  const cli = signIn();
  const r = await cli.run(["auth", "login", "repo"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ state: "pending", code: "repo" });
  expect(r.stderr).toBe('{"next":{"command":"x auth login repo"}}');
  expect(r.next).toEqual({ command: "x auth login repo" });
});

test("that next keeps the flags the call was given and its positional, quoted as a Command Line", async () => {
  const cli = signIn();
  const r = await cli.run(["auth", "login", "read write", "--label", "my laptop", "--json"]);
  expect(r.next).toEqual({ command: "x auth login 'read write' --label 'my laptop' --json" });
  expect(r.data).toEqual({ state: "pending", code: "read write" });
});

test("running the next a ctx.again result names repeats the call, which then ends without next", async () => {
  const cli = signIn();
  await cli.run(["auth", "login", "repo"]);
  const r = await cli.run(["auth", "login", "repo"]);
  expect(r.data).toEqual({ state: "done", code: "repo" });
  expect(r.stderr).toBe("");
  expect(r.next).toBeUndefined();
});

test("the data of ctx.again is checked against output, and a mismatch fails OUTPUT_INVALID", async () => {
  const login = defineCommand({
    description: "Sign in.",
    input: z.object({}),
    output: Sign,
    effect: "write",
    plan: () => null,
    // @ts-expect-error the data fails output
    apply: (_changes, ctx) => ctx.again({ state: "lost", code: "c" }),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { login } });
  const r = await cli.run(["login"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.next).toBeUndefined();
});

test("on a TTY a ctx.again result ends with waiting: and the command", async () => {
  const cli = signIn();
  const r = await cli.run(["auth", "login", "repo"], { isTTY: true });
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toBe("waiting: x auth login repo");
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("again is only on apply of a write command that is not a job", () => {
  const read = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    run: (_input, ctx) => {
      // @ts-expect-error a read command's Context has no again
      ctx.again;
      return "x";
    },
  });
  defineCommand({
    description: "Delete.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.null(),
    effect: "destructive",
    target: "id",
    plan: () => null,
    apply: (_changes, ctx) => {
      // @ts-expect-error a destructive command's Context has no again
      ctx.again;
      return null;
    },
  });
  defineCommand({
    description: "Add.",
    input: z.object({}),
    output: z.null(),
    effect: "write",
    plan: (_input, ctx) => {
      // @ts-expect-error plan's Context has no again
      ctx.again;
      return null;
    },
    apply: () => null,
  });
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    job: { done: () => true },
    run: () => "done",
  });
  defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    plan: () => null,
    apply: (_changes, ctx) => {
      // @ts-expect-error a write job's apply has no again
      ctx.again;
      return ctx.resume({ id: "d7" });
    },
  });
  expect(read.kind).toBe("command");
});

test("root help's output contract says next may repeat a write still waiting", async () => {
  const help = (await signIn().run(["--help"])).stdout;
  expect(help).toContain(
    'A list with more items, a job still running when its wait ends, or a write still waiting also writes {"next":{"command","cursor"?}}',
  );
  expect(help).toContain("or the same write, which the caller repeats to go on.");
});
