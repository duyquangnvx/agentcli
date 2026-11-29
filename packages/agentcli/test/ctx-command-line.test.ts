import { expect, test } from "vitest";
import { z } from "zod";

import { BUG_HINT } from "../src/errors.ts";
import {
  type CommandTree,
  type Context,
  createCli,
  defineCommand,
  defineResource,
} from "../src/index.ts";

const account = defineResource({
  input: z.object({ account: z.string().optional().describe("The Account to act as") }),
  create: (ctx) => ctx.input.account,
});

const thumbnail = defineCommand({
  description: "Set a Video's thumbnail.",
  input: z.object({
    id: z.string().describe("The Video"),
    image: z.string().describe("The image file"),
  }),
  output: z.null(),
  positionals: ["id"],
  effect: "write",
  uses: { account },
  examples: [{ input: { id: "v1", image: "a.jpg" } }],
  plan: () => null,
  apply: () => null,
});

const finishing = (finish: {
  readonly id: string;
  readonly image: string;
  readonly account?: string;
}) =>
  createCli({
    name: "yt",
    version: "1.0.0",
    commands: {
      video: {
        thumbnail: { set: thumbnail },
        upload: defineCommand({
          description: "Upload.",
          input: z.object({}),
          errors: { UNFINISHED: { exit: "failure", description: "A step failed." } },
          examples: [{ input: {} }],
          run: (_input, ctx) => {
            throw ctx.fail("UNFINISHED", "The thumbnail step failed.", {
              details: { finish: ctx.commandLine(thumbnail, finish) },
            });
          },
        }),
      },
    },
  });

test("ctx.commandLine hands back another command's Command Line, with its Resources' input", async () => {
  const r = await finishing({ id: "v1", image: "a b.jpg", account: "UCx" }).run([
    "video",
    "upload",
  ]);
  expect(r.error?.details).toEqual({
    finish: "yt video thumbnail set v1 --image 'a b.jpg' --account UCx",
  });
});

test("ctx.commandLine leaves out a Resource's field the input does not hold", async () => {
  const r = await finishing({ id: "v1", image: "a.jpg" }).run(["video", "upload"]);
  expect(r.error?.details).toEqual({ finish: "yt video thumbnail set v1 --image a.jpg" });
});

test("ctx.commandLine writes a positional that starts with a dash as its flag", async () => {
  const r = await finishing({ id: "-x9", image: "a.jpg" }).run(["video", "upload"]);
  expect(r.error?.details).toEqual({ finish: "yt video thumbnail set --id -x9 --image a.jpg" });
});

test("ctx.commandLine takes the input of a Resource reached through another Resource", async () => {
  const session = defineResource({ uses: { account }, create: (ctx) => ctx.account });
  const publish = defineCommand({
    description: "Publish a Video.",
    input: z.object({ id: z.string().describe("The Video") }),
    output: z.null(),
    effect: "write",
    uses: { session },
    examples: [{ input: { id: "v1" } }],
    plan: () => null,
    apply: () => null,
  });
  const r = await failing({ publish }, (ctx) =>
    ctx.commandLine(publish, { id: "v1", account: "UCx" }),
  ).run(["go"]);
  expect(r.error?.hint).toBe("Look it up. Run: x publish --id v1 --account UCx");
});

const listing = defineCommand({
  description: "List todos.",
  input: z.object({
    all: z.boolean().default(false).describe("Include done ones"),
    tag: z.string().optional().describe("Only this tag"),
  }),
  examples: [{ input: {} }],
  run: () => [],
});

const failing = (commands: CommandTree, line: (ctx: Pick<Context, "commandLine">) => string) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      ...commands,
      go: defineCommand({
        description: "Fail.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "Gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "No such todo.", { hint: `Look it up. Run: ${line(ctx)}` });
        },
      }),
    },
  });

test("ctx.commandLine renders into a hint, quoting what the shell would split", async () => {
  const cli = failing({ todo: { list: listing } }, (ctx) =>
    ctx.commandLine(listing, { all: true, tag: "a b" }),
  );
  expect((await cli.run(["go"])).error?.hint).toBe(
    "Look it up. Run: x todo list --all --tag 'a b'",
  );
});

test("ctx.commandLine naming a command outside the CLI fails as OUTPUT_INVALID", async () => {
  const r = await failing({}, (ctx) => ctx.commandLine(listing, {})).run(["go"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "OUTPUT_INVALID",
    message: "ctx.commandLine names a command that is not in this CLI.",
    hint: BUG_HINT,
  });
});

test("ctx.commandLine refuses at compile time an input that is not the named command's or its Resources'", () => {
  failing({}, (ctx) =>
    // @ts-expect-error not a field of listing
    ctx.commandLine(listing, { al: true }),
  );
  failing({}, (ctx) =>
    // @ts-expect-error a field of the wrong type
    ctx.commandLine(listing, { all: "yes" }),
  );
  failing({}, (ctx) =>
    // @ts-expect-error a Resource's field of the wrong type
    ctx.commandLine(thumbnail, { id: "v1", image: "a.jpg", account: 7 }),
  );
});

test("ctx.commandLine of an input that does not survive its Command Line fails as OUTPUT_INVALID naming why", async () => {
  const moded = defineCommand({
    description: "Set a mode.",
    input: z.object({ mode: z.enum(["fast", "slow"]).nullable().optional().describe("Mode") }),
    examples: [{ input: {} }],
    run: () => null,
  });
  const r = await failing({ mode: moded }, (ctx) => ctx.commandLine(moded, { mode: null })).run([
    "go",
  ]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "OUTPUT_INVALID",
    message: expect.stringMatching(
      /^ctx\.commandLine's input for "x mode" does not survive its command line: mode: /,
    ),
    hint: BUG_HINT,
  });
});

test("ctx.commandLine of an input that cannot be rendered fails as OUTPUT_INVALID", async () => {
  const filtered = defineCommand({
    description: "Filter items.",
    input: z.object({ where: z.record(z.string(), z.unknown()).optional().describe("Filter") }),
    examples: [{ input: {} }],
    run: () => null,
  });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const r = await failing({ filter: filtered }, (ctx) =>
    ctx.commandLine(filtered, { where: cyclic }),
  ).run(["go"]);
  expect(r.error).toMatchObject({ code: "OUTPUT_INVALID", hint: BUG_HINT });
});
