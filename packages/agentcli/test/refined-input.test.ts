import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { createCli, defineCommand, defineResource } from "../src/index.ts";

const AT_LEAST_ONE = "Give a message, a link or an image.";
const ONE_OF = "Give a link or an image, not both.";

const postFields = {
  message: z.string().optional().describe("Text"),
  link: z.string().optional().describe("Link"),
  image: z.string().optional().describe("Image path"),
};

interface Post {
  readonly message?: string | undefined;
  readonly link?: string | undefined;
  readonly image?: string | undefined;
}

const hasContent = (post: Post): boolean =>
  [post.message, post.link, post.image].some((each) => each !== undefined);

const withRules = <S extends z.ZodObject<typeof postFields>>(schema: S) =>
  schema.refine(hasContent, { error: AT_LEAST_ONE }).superRefine((post, ctx) => {
    if (post.link !== undefined && post.image !== undefined) {
      ctx.addIssue({ code: "custom", message: ONE_OF });
    }
  });

const tenant = defineResource({
  input: z.object({ tenant: z.string().optional().describe("The tenant to act as") }),
  create: (ctx) => ({ name: ctx.input.tenant ?? "default" }),
});

const cli = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    post: defineCommand({
      description: "Post.",
      input: withRules(z.object(postFields)),
      uses: { tenant },
      run: (input, ctx) => ({ input, tenant: ctx.tenant.name }),
    }),
    replace: defineCommand({
      description: "Replace a post.",
      input: withRules(z.object({ ...postFields, id: z.string().describe("Post id") })),
      output: z.object({ replaced: z.string() }),
      effect: "destructive",
      target: "id",
      plan: (input) => input,
      apply: ({ id }) => ({ replaced: id }),
    }),
    poll: defineCommand({
      description: "Poll a post.",
      input: withRules(z.object(postFields)),
      output: z.object({ done: z.boolean() }),
      job: { done: (status) => status.done },
      run: () => ({ done: true }),
    }),
    posts: defineCommand({
      description: "List posts.",
      input: withRules(z.object(postFields)),
      output: z.array(z.object({ id: z.number() })),
      list: { limit: 5 },
      run: () => [{ id: 1 }],
    }),
  },
});

const errorLineOf = (stderr: string): string | undefined => stderr.trimEnd().split("\n").at(-1);

const broken = [
  { rule: "an at-least-one rule", flags: [], message: AT_LEAST_ONE },
  { rule: "a mutually exclusive rule", flags: ["--link", "l", "--image", "i"], message: ONE_OF },
];

const calls = [
  { kind: "a plain command", argv: ["post"] },
  { kind: "a destructive command", argv: ["replace", "--id", "p1", "--confirm", "p1"] },
  { kind: "a job command", argv: ["poll", "--wait", "0"] },
  { kind: "a list command", argv: ["posts"] },
];

test.each(calls.flatMap((call) => broken.map((each) => ({ ...call, ...each }))))(
  "$rule on $kind's input refuses input that breaks it with INVALID_INPUT, exit 2, its message on the Error Line",
  async ({ argv, flags, message }) => {
    const r = await cli.run([...argv, ...flags]);
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("INVALID_INPUT");
    expect(r.error?.message).toBe(`Invalid input: ${message}`);
    expect(errorLineOf(r.stderr)).toContain(message);
  },
);

test("a refined input still takes a resource's fields beside its own", async () => {
  const r = await cli.run(["post", "--message", "hi", "--tenant", "acme"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toEqual({ input: { message: "hi" }, tenant: "acme" });
});

test("a refined input still takes --confirm on a destructive command", async () => {
  const r = await cli.run(["replace", "--id", "p1", "--link", "l", "--confirm", "p1"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toEqual({ replaced: "p1" });
});

test("a refined input still takes --wait on a job command", async () => {
  const r = await cli.run(["poll", "--image", "i", "--wait", "0"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toEqual({ done: true });
});

test("a refined input still takes --limit, --export and --output-dir on a list command", async () => {
  const cwd = await tempDir("agentcli-refined-");
  const r = await cli.run(
    ["posts", "--message", "hi", "--limit", "2", "--export", "--output-dir", "out"],
    { cwd },
  );
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ count: 1 });
});

const WINDOW_ORDER = "Give --from before --to.";

const timeWindow = defineResource({
  input: z
    .object({
      from: z.number().optional().describe("Start of the window"),
      to: z.number().optional().describe("End of the window"),
    })
    .refine(({ from, to }) => from === undefined || to === undefined || from < to, {
      error: WINDOW_ORDER,
    }),
  create: (ctx) => ({ from: ctx.input.from, to: ctx.input.to }),
});

const span = defineResource({
  uses: { timeWindow },
  create: (ctx) => ctx.timeWindow,
});

const windowStatus = defineCommand({
  description: "Check a window's tally.",
  input: z.object({}),
  output: z.object({ done: z.boolean() }),
  job: { done: (status) => status.done },
  uses: { timeWindow },
  run: () => ({ done: true }),
});

const windowed = createCli({
  name: "w",
  version: "1.0.0",
  commands: {
    report: defineCommand({
      description: "Report on a window.",
      input: z.object({}),
      uses: { timeWindow },
      run: (_input, ctx) => ctx.timeWindow,
    }),
    tally: defineCommand({
      description: "Tally a window.",
      input: z.object({}),
      output: z.object({ done: z.boolean() }),
      job: { done: (status) => status.done },
      uses: { timeWindow },
      run: () => ({ done: true }),
    }),
    events: defineCommand({
      description: "List a window's events.",
      input: z.object({}),
      output: z.array(z.object({ id: z.number() })),
      list: { limit: 5 },
      uses: { timeWindow },
      run: () => [{ id: 1 }],
    }),
    share: defineCommand({
      description: "Share a post over a window.",
      input: withRules(z.object(postFields)),
      uses: { timeWindow },
      run: (input, ctx) => ({ input, timeWindow: ctx.timeWindow }),
    }),
    start: defineCommand({
      description: "Start a tally whose status command reads a window.",
      input: z.object({}),
      effect: "write",
      job: { resume: windowStatus },
      plan: () => ({}),
      apply: (_changes, ctx) => ctx.resume({}),
    }),
    status: windowStatus,
    spanned: defineCommand({
      description: "Report on a window through another Resource.",
      input: z.object({}),
      uses: { span },
      run: (_input, ctx) => ctx.span,
    }),
  },
});

const windowCalls = [
  { kind: "a plain command", argv: ["report"] },
  { kind: "a job command", argv: ["tally", "--wait", "0"] },
  { kind: "a list command", argv: ["events"] },
  { kind: "a command with its own refined input", argv: ["share", "--message", "hi"] },
  { kind: "a command that reaches it through another Resource", argv: ["spanned"] },
  { kind: "a write job whose status command uses it", argv: ["start", "--wait", "0"] },
];

test.each(windowCalls)(
  "a rule on a Resource's input refuses $kind's input that breaks it with INVALID_INPUT, exit 2, its message on the Error Line",
  async ({ argv }) => {
    const r = await windowed.run([...argv, "--from", "5", "--to", "1"]);
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("INVALID_INPUT");
    expect(r.error?.message).toBe(`Invalid input: ${WINDOW_ORDER}`);
    expect(errorLineOf(r.stderr)).toContain(WINDOW_ORDER);
  },
);

test("a call that breaks both its command's rule and a Resource's names both, the command's first", async () => {
  const r = await windowed.run(["share", "--from", "5", "--to", "1"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.message).toBe(`Invalid input: ${AT_LEAST_ONE}; ${WINDOW_ORDER}`);
});

test("input that keeps a Resource's rule reaches its create", async () => {
  const r = await windowed.run(["report", "--from", "1", "--to", "5"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toEqual({ from: 1, to: 5 });
});
