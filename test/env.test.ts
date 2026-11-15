import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.js";

const deployEnv = z.object({
  DEPLOY_TOKEN: z.string().describe("Token for deploys"),
  DEPLOY_URL: z.url().describe("Where to deploy"),
});

const deploy = defineCommand({
  description: "Deploy the app.",
  input: z.object({ app: z.string().describe("App name") }),
  env: deployEnv,
  positionals: ["app"],
  examples: [{ input: { app: "web" } }],
  run: (input, ctx) => ({ app: input.app, url: ctx.env.DEPLOY_URL }),
});

const cli = createCli({ name: "ship", version: "1.0.0", commands: { deploy } });

test("missing variables fail as one usage error naming each, before run", async () => {
  const r = await cli.run(["deploy", "web"], { env: { DEPLOY_TOKEN: "" } });
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("MISSING_ENV");
  expect(r.envelope?.error?.hint).toContain("DEPLOY_TOKEN");
  expect(r.envelope?.error?.hint).toContain("DEPLOY_URL");
});

test("a present but malformed variable fails as ENV_INVALID without echoing its value", async () => {
  const r = await cli.run(["deploy", "web"], {
    env: { DEPLOY_TOKEN: "s3cr3t-value", DEPLOY_URL: "not a url" },
  });
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("ENV_INVALID");
  expect(r.envelope?.error?.hint).toContain("DEPLOY_URL (Where to deploy)");
  expect(r.stdout).not.toContain("not a url");
  expect(r.stdout).not.toContain("s3cr3t-value");
});

test("ctx.env holds only the declared variables, parsed", async () => {
  const seen: unknown[] = [];
  const port = defineCommand({
    description: "Show the port.",
    input: z.object({}),
    env: z.object({
      PORT: z.coerce.number().default(8080).describe("Port to listen on"),
    }),
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      seen.push(ctx.env);
      return ctx.env.PORT + 1;
    },
  });
  const portCli = createCli({ name: "p", version: "1", commands: { port } });
  const r = await portCli.run(["port"], { env: { PORT: "3000", HOME: "/h" } });
  expect(r.envelope?.data).toBe(3001);
  expect(seen).toEqual([{ PORT: 3000 }]);
  const unset = await portCli.run(["port"], { env: { PORT: "" } });
  expect(unset.envelope?.data).toBe(8081);
});

test("help, schema and version never require the environment", async () => {
  for (const argv of [
    ["deploy", "--help"],
    ["deploy", "--schema"],
    ["--version"],
    ["--help"],
  ]) {
    expect((await cli.run(argv, { env: {} })).exitCode).toBe(0);
  }
});

test("the environment is checked after input and before the --yes and --dry-run gates", async () => {
  const wipe = defineCommand({
    description: "Wipe the bucket.",
    input: z.object({ bucket: z.string().describe("Bucket") }),
    env: deployEnv,
    effect: "destructive",
    examples: [{ input: { bucket: "b" } }],
    plan: () => ({}),
    apply: () => null,
  });
  const wipeCli = createCli({ name: "w", version: "1", commands: { wipe } });
  const noInput = await wipeCli.run(["wipe"], { env: {} });
  expect(noInput.envelope?.error?.code).not.toBe("MISSING_ENV");
  const noYes = await wipeCli.run(["wipe", "--bucket", "b"], { env: {} });
  expect(noYes.envelope?.error?.code).toBe("MISSING_ENV");
  const dry = await wipeCli.run(["wipe", "--bucket", "b", "--dry-run"], {
    env: {},
  });
  expect(dry.envelope?.error?.code).toBe("MISSING_ENV");
});

const status = defineCommand({
  description: "Show deploy status.",
  input: z.object({}),
  env: z.object({
    DEPLOY_TOKEN: deployEnv.shape.DEPLOY_TOKEN.optional(),
    REGION: z.string().default("eu").describe("Region to query"),
  }),
  examples: [{ input: {} }],
  run: () => null,
});
const helpCli = createCli({
  name: "ship",
  version: "1.0.0",
  commands: { deploy, status },
});

test("command help lists its environment from the schema", async () => {
  const r = await helpCli.run(["status", "--help"], { isTTY: true });
  expect(r.stdout).toContain(
    [
      "Environment:",
      "  DEPLOY_TOKEN  Token for deploys (optional)",
      '  REGION        Region to query (default: "eu")',
    ].join("\n"),
  );
});

test("root help lists every command's environment with who requires it", async () => {
  const r = await helpCli.run(["--help"], { isTTY: true });
  expect(r.stdout).toContain(
    [
      "Environment:",
      "  DEPLOY_TOKEN  Token for deploys (required by deploy; read by status)",
      "  DEPLOY_URL    Where to deploy (required by deploy)",
      "  REGION        Region to query (read by status)",
    ].join("\n"),
  );
});

test("--schema publishes each command's environment as JSON Schema", async () => {
  const r = await helpCli.run(["deploy", "--schema"], { env: {} });
  expect(r.envelope?.data.env).toEqual({
    type: "object",
    properties: {
      DEPLOY_TOKEN: { type: "string", description: "Token for deploys" },
      DEPLOY_URL: {
        type: "string",
        format: "uri",
        description: "Where to deploy",
      },
    },
    required: ["DEPLOY_TOKEN", "DEPLOY_URL"],
  });
});

test("a refinement across variables fails as ENV_INVALID naming them, and custom messages never reach the output", async () => {
  const pair = defineCommand({
    description: "Pair.",
    input: z.object({}),
    env: z
      .object({
        A: z
          .string()
          .refine((v) => v.length > 3, { error: (i) => `bad ${i.input}` })
          .describe("First"),
        B: z.string().describe("Second"),
      })
      .refine((v) => v.A !== v.B),
    examples: [{ input: {} }],
    run: () => null,
  });
  const pairCli = createCli({ name: "p", version: "1", commands: { pair } });
  const same = await pairCli.run(["pair"], { env: { A: "same", B: "same" } });
  expect(same.envelope?.error?.code).toBe("ENV_INVALID");
  expect(same.envelope?.error?.hint).toBe(
    "Fix A (First), B (Second) and re-run.",
  );
  const short = await pairCli.run(["pair"], { env: { A: "s3c", B: "x" } });
  expect(short.envelope?.error?.code).toBe("ENV_INVALID");
  expect(short.stdout).not.toContain("s3c");
});
