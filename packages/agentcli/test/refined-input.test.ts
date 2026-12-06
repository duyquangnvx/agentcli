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
