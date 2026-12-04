import { expect, test } from "vitest";
import { z } from "zod";

import { CliError, createCli, defineCommand } from "../src/index.ts";

const returning = (value: unknown) =>
  defineCommand({
    description: "Return a value.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => value,
  });

test("a piped success prints the data alone as one compact JSON line, stderr empty", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: { get: returning({ id: 1, title: "A" }) },
  });
  const r = await cli.run(["get"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toBe('{"id":1,"title":"A"}');
  expect(r.stderr).toBe("");
  expect(r.data).toEqual({ id: 1, title: "A" });
});

const cliOf = (commands: Parameters<typeof createCli>[0]["commands"]) =>
  createCli({ name: "x", version: "1.0.0", commands });

test("arrays and scalars print as one JSON value; undefined prints null", async () => {
  const cli = cliOf({ list: returning([1, 2]), count: returning(3), none: returning(undefined) });
  expect((await cli.run(["list"])).stdout).toBe("[1,2]");
  expect((await cli.run(["count"])).stdout).toBe("3");
  const none = await cli.run(["none"]);
  expect(none.stdout).toBe("null");
  expect(none.data).toBeNull();
});

test("a value whose JSON is undefined prints null", async () => {
  const r = await cliOf({ get: returning({ toJSON: () => undefined }) }).run(["get"]);
  expect(r.stdout).toBe("null");
  expect(r.data).toBeNull();
});

test("a Blob in the data prints as its size and type, piped and on a TTY", async () => {
  const cli = cliOf({ get: returning({ photo: new Blob(["abc"], { type: "image/png" }) }) });
  expect((await cli.run(["get"])).stdout).toBe('{"photo":{"size":3,"type":"image/png"}}');
  expect(JSON.parse((await cli.run(["get"], { isTTY: true })).stdout)).toEqual({
    photo: { size: 3, type: "image/png" },
  });
});

test("a FormData in the data prints as its parts in order, a file part as its name, size and type", async () => {
  const form = new FormData();
  form.append("title", "v1");
  form.append("file", new File(["abc"], "logo.png", { type: "image/png" }));
  form.append("title", "v2");

  const r = await cliOf({ get: returning({ body: form }) }).run(["get"]);

  expect(r.data).toEqual({ body: form });
  expect(r.stdout).toBe(
    '{"body":[{"name":"title","value":"v1"},{"name":"file","value":{"name":"logo.png","size":3,"type":"image/png"}},{"name":"title","value":"v2"}]}',
  );
});

test("ctx.log writes to stderr, and a log before a failure precedes the Error Line", async () => {
  const cli = cliOf({
    go: defineCommand({
      description: "Log, then fail.",
      input: z.object({ fail: z.boolean().default(false).describe("Fail after logging") }),
      errors: { NOPE: { exit: "failure", description: "It said no." } },
      examples: [{ input: {} }],
      run: ({ fail }, ctx) => {
        ctx.log("working");
        if (fail) throw ctx.fail("NOPE", "No.");
        return 1;
      },
    }),
  });
  const ok = await cli.run(["go"]);
  expect([ok.stdout, ok.stderr]).toEqual(["1", "working"]);
  const failed = await cli.run(["go", "--fail"]);
  expect(failed.stdout).toBe("");
  expect(failed.stderr).toBe(
    'working\n{"error":{"code":"NOPE","message":"No.","retryable":false}}',
  );
});

const added = defineCommand({
  description: "Add a todo.",
  input: z.object({ title: z.string().describe("Title") }),
  output: z.object({ id: z.number(), title: z.string() }),
  positionals: ["title"],
  errors: { NOT_FOUND: { exit: "notFound", description: "No such todo." } },
  examples: [{ input: { title: "A" } }],
  run: ({ title }, ctx) => {
    if (title === "missing") throw ctx.fail("NOT_FOUND", "No todo 9.", { hint: "List them." });
    return { id: 1, title };
  },
  render: (todo) => `Added #${todo.id}: ${todo.title}`,
});

test("a TTY success shows the command's render", async () => {
  const r = await cliOf({ add: added }).run(["add", "A"], { isTTY: true });
  expect(r.stdout).toBe("Added #1: A");
  expect(r.data).toBeUndefined();
});

test("a TTY failure prints nothing on stdout and the error as text on stderr", async () => {
  const r = await cliOf({ add: added }).run(["add", "missing"], { isTTY: true });
  expect(r.exitCode).toBe(3);
  expect(r.stdout).toBe("");
  expect(r.stderr).toBe("error [NOT_FOUND]: No todo 9.\n  hint: List them.");
});

test("--json=true forces JSON on a TTY, even when the command is unknown", async () => {
  const cli = cliOf({ add: added });
  expect((await cli.run(["add", "A", "--json=true"], { isTTY: true })).stdout).toBe(
    '{"id":1,"title":"A"}',
  );
  const unknown = await cli.run(["--json=true", "lsit"], { isTTY: true });
  expect(unknown.exitCode).toBe(2);
  expect(unknown.error?.code).toBe("UNKNOWN_COMMAND");
});

test("--json=false keeps text on a TTY", async () => {
  const r = await cliOf({ add: added }).run(["add", "A", "--json=false"], { isTTY: true });
  expect(r.stdout).toBe("Added #1: A");
});

test("a rejected --json false still prints its error as a JSON Error Line on a TTY", async () => {
  const r = await cliOf({ add: added }).run(["add", "A", "--json", "false"], { isTTY: true });
  expect(r.exitCode).toBe(2);
  expect(JSON.parse(r.stderr.split("\n").at(-1) ?? "")).toMatchObject({
    error: { code: "UNEXPECTED_ARGUMENT" },
  });
});

test("--json as the value of a flag does not switch a TTY to JSON", async () => {
  const r = await cliOf({ add: added }).run(["add", "--title", "--json"], { isTTY: true });
  expect(r.stdout).toBe("Added #1: --json");
});

test("data that fails the output schema exits 1 as OUTPUT_INVALID", async () => {
  const broken = defineCommand({
    description: "Return the wrong shape.",
    input: z.object({}),
    output: z.object({ id: z.number() }),
    examples: [{ input: {} }],
    run: () => ({ id: "1" as unknown as number }),
  });
  const r = await cliOf({ broken }).run(["broken"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
});

test("a render that throws on a TTY exits 1 as INTERNAL", async () => {
  const shown = defineCommand({
    description: "Show.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => ({}),
    render: () => {
      throw new Error("render bug");
    },
  });
  const r = await cliOf({ shown }).run(["shown"], { isTTY: true });
  expect(r.exitCode).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toMatch(/^error \[INTERNAL\]: render bug/);
});

const cyclic = (): unknown => {
  const node: { self?: unknown } = {};
  node.self = node;
  return node;
};

test.each([
  ["a bigint", () => 1n],
  ["a cyclic object", cyclic],
])(
  "data JSON cannot hold (%s) fails exit 1 as OUTPUT_INVALID with an Error Line",
  async (_, make) => {
    const cli = cliOf({ get: returning(make()) });
    for (const isTTY of [false, true]) {
      const r = await cli.run(["get"], { isTTY });
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toBe("");
    }
    const piped = await cli.run(["get"]);
    expect(piped.error?.code).toBe("OUTPUT_INVALID");
    expect(JSON.parse(piped.stderr.split("\n").at(-1) ?? "")).toEqual({ error: piped.error });
  },
);

test.each([
  ["a BigInt", () => ({ id: 1n })],
  [
    "a toJSON that throws",
    () => ({
      toJSON: () => {
        throw new Error("no JSON here");
      },
    }),
  ],
  [
    "a toJSON that throws an Error whose message throws",
    () => ({
      toJSON: () => {
        const error = new Error();
        Object.defineProperty(error, "message", {
          get: () => {
            throw new Error("no message");
          },
        });
        throw error;
      },
    }),
  ],
  [
    "a toJSON that throws a non-Error without a prototype",
    () => ({
      toJSON: () => {
        throw Object.create(null);
      },
    }),
  ],
  [
    "a toJSON that throws a multi-line message",
    () => ({
      toJSON: () => {
        throw new Error('secret\n{"error":{}}');
      },
    }),
  ],
])(
  "an error whose details JSON cannot hold (%s) keeps its Error Code, with a line before it saying details were left out",
  async (_, details) => {
    const cli = cliOf({
      go: defineCommand({
        description: "Fail with odd details.",
        input: z.object({}),
        errors: { ODD: { exit: "notFound", description: "Odd." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("ODD", "Odd.", { details: details() });
        },
      }),
    });
    const piped = await cli.run(["go"]);
    expect(piped.exitCode).toBe(3);
    expect(piped.stdout).toBe("");
    expect(piped.error).toEqual({ code: "ODD", message: "Odd.", retryable: false });
    const lines = piped.stderr.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("The details of ODD could not be serialised and were left out.");
    expect(JSON.parse(lines[1] ?? "")).toEqual({ error: piped.error });
    const tty = await cli.run(["go"], { isTTY: true });
    expect(tty.exitCode).toBe(3);
    expect(tty.stderr).toBe("error [ODD]: Odd.");
  },
);

test("a declared code thrown from render keeps its Exit Class", async () => {
  const shown = defineCommand({
    description: "Show.",
    input: z.object({}),
    errors: { GONE: { exit: "notFound", description: "Gone." } },
    examples: [{ input: {} }],
    run: () => ({}),
    render: () => {
      throw new CliError("GONE", "Gone.");
    },
  });
  const r = await cliOf({ shown }).run(["shown"], { isTTY: true });
  expect(r.exitCode).toBe(3);
  expect(r.stderr).toBe("error [GONE]: Gone.");
});
