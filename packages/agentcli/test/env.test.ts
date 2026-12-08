import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../src/index.ts";

let runs = 0;

const deploy = defineCommand({
  summary: "Deploy the app.",
  input: z.object({}),
  env: z.object({
    API_URL: z.url().describe("Base URL of the API"),
    API_TOKEN: z.string().describe("Token for the API"),
    RETRIES: z.coerce.number().int().default(3).describe("How often to retry"),
    REGION: z.string().optional().describe("Region to deploy to"),
  }),
  examples: [{ input: {} }],
  run: (_input, ctx) => {
    runs++;
    return ctx.env;
  },
});

const cli = createCli({ name: "x", version: "1.0.0", commands: { deploy } });

const VALID = { API_URL: "https://api.example.com", API_TOKEN: "t0k3n" };

test("missing variables fail exit 2 MISSING_ENV before run, the hint naming every one", async () => {
  const before = runs;
  const r = await cli.run(["deploy"], { env: {} });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "MISSING_ENV",
    message: "Missing environment variables: API_URL, API_TOKEN.",
    hint: "Set API_URL (Base URL of the API), API_TOKEN (Token for the API) and re-run.",
  });
  expect(runs).toBe(before);
});

test("an empty value counts as missing", async () => {
  const r = await cli.run(["deploy"], { env: { ...VALID, API_TOKEN: "" } });
  expect(r.error?.code).toBe("MISSING_ENV");
  expect(r.error?.message).toBe("Missing environment variable: API_TOKEN.");
});

test("a malformed value fails exit 2 ENV_INVALID naming the variable but never its value", async () => {
  const r = await cli.run(["deploy"], { env: { ...VALID, API_URL: "not-a-url-s3cr3t" } });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "ENV_INVALID",
    hint: "Fix API_URL (Base URL of the API) and re-run.",
  });
  expect(r.stdout + r.stderr).not.toMatch(/s3cr3t/);
});

test("a refinement across variables names each one set, and its message never reaches output", async () => {
  const pair = defineCommand({
    summary: "Use a pair.",
    input: z.object({}),
    env: z
      .object({ A: z.string().describe("First"), B: z.string().describe("Second") })
      .refine(({ A, B }) => A !== B, { message: "A and B are both s3cr3t" }),
    examples: [{ input: {} }],
    run: () => null,
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { pair } }).run(["pair"], {
    env: { A: "s3cr3t", B: "s3cr3t" },
  });
  expect(r.error).toMatchObject({
    code: "ENV_INVALID",
    hint: "Fix A (First), B (Second) and re-run.",
  });
  expect(r.stdout + r.stderr).not.toMatch(/s3cr3t/);
});

test("ctx.env holds only the declared variables, coerced, with defaults for unset and empty ones", async () => {
  const r = await cli.run(["deploy"], { env: { ...VALID, RETRIES: "", OTHER: "x" } });
  expect(r.data).toEqual({ ...VALID, RETRIES: 3 });
  expect((await cli.run(["deploy"], { env: { ...VALID, RETRIES: "5" } })).data).toEqual({
    ...VALID,
    RETRIES: 5,
  });
});

test("the environment is checked after the input", async () => {
  const strict = defineCommand({
    summary: "Need both.",
    input: z.object({ id: z.number().describe("Id") }),
    env: z.object({ TOKEN: z.string().describe("Token") }),
    examples: [{ input: { id: 1 } }],
    run: () => null,
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { strict } }).run(["strict"]);
  expect(r.error?.code).toBe("INVALID_INPUT");
});

test("--help, --schema and --version succeed with an empty environment", async () => {
  for (const argv of [
    [],
    ["--help"],
    ["deploy", "--help"],
    ["--schema"],
    ["deploy", "--schema"],
    ["--version"],
  ]) {
    const r = await cli.run(argv, { env: {} });
    expect(r.error).toBeUndefined();
    expect(r.exitCode).toBe(0);
  }
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("ctx.env is typed from the declaration, and has no index signature without one", () => {
  defineCommand({
    summary: "Typed.",
    input: z.object({}),
    env: z.object({
      PORT: z.coerce.number().describe("Port"),
      HOST: z.string().optional().describe("Host"),
    }),
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      const port: number = ctx.env.PORT;
      const host: string | undefined = ctx.env.HOST;
      // @ts-expect-error not declared
      ctx.env.OTHER;
      return { port, host };
    },
  });
  defineCommand({
    summary: "Untyped.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      // @ts-expect-error a command without env declares no variable
      ctx.env.PORT;
      return null;
    },
  });
});

test("command help lists each variable with its description and whether it is needed", async () => {
  expect((await cli.run(["deploy", "--help"])).stdout).toMatch(
    /Environment:\n {2}API_URL {4}Base URL of the API \(required\)\n {2}API_TOKEN {2}Token for the API \(required\)\n {2}RETRIES {4}How often to retry \(default: 3\)\n {2}REGION {5}Region to deploy to\n/,
  );
  expect((await cli.run(["deploy", "--help"], { envFile: "/cfg/x/.env" })).stdout).toMatch(
    /Region to deploy to\n {2}Also read from \/cfg\/x\/\.env; the environment wins\.\n/,
  );
});

test("root help lists every variable once, required when every command needs it, else saying some do", async () => {
  const status = defineCommand({
    summary: "Show status.",
    input: z.object({}),
    env: z.object({ API_URL: z.url().optional().describe("Base URL of the API") }),
    examples: [{ input: {} }],
    run: () => null,
  });
  const both = createCli({ name: "x", version: "1.0.0", commands: { deploy, ops: { status } } });
  const help = (await both.run([], { envFile: "/cfg/x/.env" })).stdout;
  expect(help).toMatch(
    /Environment:\n {2}API_URL {4}Base URL of the API \(required by some commands\)\n {2}API_TOKEN {2}Token for the API \(required by some commands\)\n/,
  );
  expect(help).toMatch(/Also read from \/cfg\/x\/\.env; the environment wins\./);
  expect(help).not.toMatch(/required by deploy|read by/);
  expect((await both.run(["ops", "--help"])).stdout).toMatch(
    /Environment:\n {2}API_URL {2}Base URL of the API\n/,
  );
  const alone = createCli({ name: "x", version: "1.0.0", commands: { deploy } });
  expect((await alone.run([])).stdout).toMatch(
    /Environment:\n {2}API_URL {4}Base URL of the API \(required\)\n/,
  );
});

test("a command without env has no Environment section", async () => {
  const bare = defineCommand({
    summary: "Bare.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => null,
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { bare } }).run([
    "bare",
    "--help",
  ]);
  expect(r.stdout).not.toMatch(/Environment:/);
  expect(
    (await createCli({ name: "x", version: "1.0.0", commands: { bare } }).run([])).stdout,
  ).not.toMatch(/Environment:/);
});

test("--schema publishes env as JSON Schema", async () => {
  const r = await cli.run(["deploy", "--schema"]);
  expect(r.data).toMatchObject({
    env: {
      type: "object",
      properties: {
        API_URL: { type: "string", format: "uri", description: "Base URL of the API" },
        RETRIES: { type: "integer", default: 3 },
      },
      required: ["API_URL", "API_TOKEN"],
    },
  });
  const root = await cli.run(["--schema"]);
  expect(root.data).toMatchObject({
    commands: [{ command: "deploy", env: { required: ["API_URL", "API_TOKEN"] } }],
    errors: {
      MISSING_ENV: { exitCode: 2 },
      ENV_INVALID: { exitCode: 2 },
      ENV_FILE_UNREADABLE: { exitCode: 5 },
    },
  });
});

const SECRET = "s3cr3t-invalid-json";

const runWithEnv = (env: z.ZodObject, values: Readonly<Record<string, string>>) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        summary: "Read env.",
        input: z.object({}),
        env,
        examples: [{ input: {} }],
        run: () => "ran",
      }),
    },
  }).run(["go"], { env: values });

const leaks = (r: Awaited<ReturnType<typeof runWithEnv>>, secret: string) =>
  JSON.stringify(r).includes(secret);

test("a throw while parsing env fails ENV_INVALID naming the schema's variables, never the thrown text", async () => {
  const r = await runWithEnv(
    z.object({
      TOKEN: z
        .string()
        .transform((s): unknown => JSON.parse(s))
        .describe("Token"),
    }),
    { TOKEN: SECRET },
  );
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({ code: "ENV_INVALID", hint: "Fix TOKEN (Token) and re-run." });
  expect(leaks(r, SECRET)).toBe(false);
});

test("an issue whose path is not a declared variable names the schema's variables, not the path", async () => {
  const r = await runWithEnv(
    z.object({ TOKEN: z.string().describe("Token") }).superRefine(({ TOKEN }, ctx) => {
      ctx.addIssue({ code: "custom", message: "bad", path: [TOKEN.slice(0, 6)] });
    }),
    { TOKEN: SECRET },
  );
  expect(r.error).toMatchObject({ code: "ENV_INVALID", hint: "Fix TOKEN (Token) and re-run." });
  expect(leaks(r, SECRET.slice(0, 6))).toBe(false);
});

test("a refinement without a path fails ENV_INVALID even when no variable is set", async () => {
  const r = await runWithEnv(
    z
      .object({
        A: z.string().optional().describe("First"),
        B: z.string().optional().describe("Second"),
      })
      .refine(({ A, B }) => Boolean(A) || Boolean(B)),
    {},
  );
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "ENV_INVALID",
    hint: "Fix A (First), B (Second) and re-run.",
  });
});

test("--schema lists a variable as required when one declaration that joins the env requires it", async () => {
  const optionalHost = defineResource({
    env: z.object({ HOST: z.string().optional().describe("Host name") }),
    create: (ctx) => ctx.env.HOST,
  });
  const connect = defineCommand({
    summary: "Connect.",
    input: z.object({}),
    env: z.object({ HOST: z.string().describe("Host name") }),
    uses: { host: optionalHost },
    examples: [{ input: {} }],
    run: (_input, ctx) => ctx.env.HOST,
  });
  const joined = createCli({ name: "x", version: "1.0.0", commands: { connect } });
  const r = await joined.run(["connect", "--schema"]);
  expect(r.data).toMatchObject({ env: { required: ["HOST"] } });
});
