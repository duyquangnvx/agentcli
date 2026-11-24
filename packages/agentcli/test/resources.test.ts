import { expect, test, vi } from "vitest";
import { z } from "zod";

import {
  type AgainContext,
  CliError,
  createCli,
  defineCommand,
  defineResource,
  type ListContext,
  type Resource,
  type ResumeContext,
  replace,
} from "../src/index.ts";
import type { RESERVED_KEYS } from "../src/resource.ts";
import { urlOf } from "./fetch-input.ts";

interface Db {
  query(sql: string): string[];
}

/** A resource whose create and dispose are recorded in `events`. */
const recordingDb = (events: string[]) =>
  defineResource({
    env: z.object({ DB_URL: z.string().describe("Database URL") }),
    create: (ctx): Db => {
      events.push(`create ${ctx.env.DB_URL}`);
      return { query: (sql) => [sql] };
    },
    dispose: () => {
      events.push("dispose");
    },
  });

test("a command that uses a resource gets it on ctx, created before run and disposed after", async () => {
  const events: string[] = [];
  const db = recordingDb(events);
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      rows: defineCommand({
        description: "Read rows.",
        input: z.object({}),
        uses: { db },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          events.push("run");
          return ctx.db.query("select 1");
        },
      }),
    },
  });
  const r = await cli.run(["rows"], { env: { DB_URL: "postgres://db" } });
  expect(r.data).toEqual(["select 1"]);
  expect(events).toEqual(["create postgres://db", "run", "dispose"]);
});

const DB_ENV = { DB_URL: "postgres://db" };

const AUTH = { AUTH_REQUIRED: { exit: "permission", description: "Sign in first." } } as const;

const dbWith = (events: string[], create: () => Db = () => ({ query: (sql) => [sql] })) =>
  defineResource({
    env: z.object({ DB_URL: z.string().describe("Database URL") }),
    errors: AUTH,
    create,
    dispose: () => {
      events.push("dispose");
    },
  });

const rowsUsing = (db: ReturnType<typeof dbWith>, run: (db: Db) => unknown = (d) => d.query("q")) =>
  defineCommand({
    description: "Read rows.",
    input: z.object({}),
    uses: { db },
    examples: [{ input: {} }],
    run: (_input, ctx) => run(ctx.db),
  });

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("ctx carries only the resources a command lists, typed from create", () => {
  const db = dbWith([]);
  defineCommand({
    description: "Typed.",
    input: z.object({}),
    uses: { db },
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      const rows: string[] = ctx.db.query("q");
      const url: string = ctx.env.DB_URL;
      // @ts-expect-error not declared by the command or its resources
      ctx.env.OTHER;
      return [rows, url];
    },
  });
  defineCommand({
    description: "Without uses.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      // @ts-expect-error the command lists no resource
      ctx.db;
      return null;
    },
  });
});

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

test("the reserved uses keys are exactly the fields of the Contexts a command receives", () => {
  type ContextKeys = keyof (ListContext & ResumeContext<z.ZodObject> & AgainContext<z.ZodType>);
  const same: Same<ContextKeys, (typeof RESERVED_KEYS)[number]> = true;
  expect(same).toBe(true);
});

test("a uses key naming a Context field is a type error and a createCli issue", () => {
  const db = dbWith([]);
  const command = defineCommand({
    description: "Clash.",
    input: z.object({}),
    // @ts-expect-error env is the Context's own field
    uses: { env: db },
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { clash: command } })).toThrow(
    'clash: uses key "env" is a field the Context already has; rename it.',
  );
});

test("without the resource's variable, the call fails MISSING_ENV before create; a command not using it runs", async () => {
  const events: string[] = [];
  const db = dbWith(events, () => {
    events.push("create");
    return { query: () => [] };
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      rows: rowsUsing(db),
      ping: defineCommand({
        description: "Ping.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => "pong",
      }),
    },
  });
  const r = await cli.run(["rows"]);
  expect(r.error?.code).toBe("MISSING_ENV");
  expect(r.error?.message).toBe("Missing environment variable: DB_URL.");
  expect(events).toEqual([]);
  expect((await cli.run(["ping"])).data).toBe("pong");
});

test("help and --schema list the resource's variables and Error Codes on each command using it", async () => {
  const db = dbWith([]);
  const cli = createCli({ name: "x", version: "1.0.0", commands: { rows: rowsUsing(db) } });
  const help = (await cli.run(["rows", "--help"])).stdout;
  expect(help).toMatch(/Environment:\n {2}DB_URL {2}Database URL \(required\)/);
  expect(help).toMatch(/AUTH_REQUIRED/);
  const schema = (await cli.run(["rows", "--schema"])).data;
  expect(schema).toMatchObject({
    env: { properties: { DB_URL: { type: "string", description: "Database URL" } } },
    errors: { AUTH_REQUIRED: { description: "Sign in first." } },
  });
});

test("a code the resource declares keeps its Exit Class, thrown from create's fail or from run", async () => {
  const failing = defineResource({
    errors: AUTH,
    create: (ctx): Db => {
      throw ctx.fail("AUTH_REQUIRED", "Not signed in.");
    },
  });
  const fromCreate = defineCommand({
    description: "Use it.",
    input: z.object({}),
    uses: { failing },
    examples: [{ input: {} }],
    run: () => null,
  });
  const fromRun = rowsUsing(dbWith([]), () => {
    throw new CliError("AUTH_REQUIRED", "Token expired.");
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: { "from-create": fromCreate, b: fromRun },
  });
  const created = await cli.run(["from-create"]);
  expect([created.exitCode, created.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
  const ran = await cli.run(["b"], { env: DB_ENV });
  expect([ran.exitCode, ran.error?.code]).toEqual([5, "AUTH_REQUIRED"]);
});

const API = "https://api.example.com";

/** A client built in create that sends with the resource's fetch. */
const api = defineResource({
  create: (ctx) => ({
    post: async (path: string) => (await ctx.fetch(`${API}${path}`, { method: "POST" })).status,
  }),
});

test("a resource's client that POSTs in plan fails UNSAFE_METHOD_IN_PLAN, and POSTs in apply", async () => {
  const sent: string[] = [];
  const server: typeof fetch = async (input, init) => {
    sent.push(`${init?.method} ${urlOf(input)}`);
    return new Response(null, { status: 201 });
  };
  const commandPosting = (phase: "plan" | "apply") =>
    defineCommand({
      description: "Post.",
      input: z.object({}),
      output: z.number(),
      effect: "write",
      uses: { api },
      examples: [{ input: {} }],
      plan: async (_input, ctx) => (phase === "plan" ? ctx.api.post("/plan") : 0),
      apply: async (_changes, ctx) => ctx.api.post("/apply"),
    });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: { early: commandPosting("plan"), late: commandPosting("apply") },
  });
  expect((await cli.run(["early"], { fetch: server })).error?.code).toBe("UNSAFE_METHOD_IN_PLAN");
  expect(await cli.run(["late"], { fetch: server })).toMatchObject({ exitCode: 0, data: 201 });
  expect(sent).toEqual([`POST ${API}/apply`]);
});

test.each([
  ["a success", () => ["row"], 0],
  [
    "a CliError",
    () => {
      throw new CliError("AUTH_REQUIRED", "No.");
    },
    5,
  ],
  [
    "any other throw",
    () => {
      throw new Error("boom");
    },
    1,
  ],
])("dispose runs after %s", async (_name, run, exitCode) => {
  const events: string[] = [];
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: { rows: rowsUsing(dbWith(events), run) },
  });
  expect((await cli.run(["rows"], { env: DB_ENV })).exitCode).toBe(exitCode);
  expect(events).toEqual(["dispose"]);
});

test("dispose runs after a dry run", async () => {
  const events: string[] = [];
  const db = dbWith(events);
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      wipe: defineCommand({
        description: "Wipe rows.",
        input: z.object({}),
        output: z.null(),
        effect: "write",
        uses: { db },
        examples: [{ input: {} }],
        plan: (_input, ctx) => ctx.db.query("q"),
        apply: () => null,
      }),
    },
  });
  expect((await cli.run(["wipe", "--dry-run"], { env: DB_ENV })).dryRun).toBeDefined();
  expect(events).toEqual(["dispose"]);
});

test("a dispose that throws leaves exit 0 and the data, and is logged before nothing else", async () => {
  const db = defineResource({
    create: (): Db => ({ query: (sql) => [sql] }),
    dispose: () => {
      throw new Error("socket already closed");
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      rows: defineCommand({
        description: "Read rows.",
        input: z.object({}),
        uses: { db },
        examples: [{ input: {} }],
        run: (_input, ctx) => ctx.db.query("q"),
      }),
    },
  });
  const r = await cli.run(["rows"]);
  expect([r.exitCode, r.data]).toEqual([0, ["q"]]);
  expect(r.stderr).toBe('Resource "db" failed to dispose: socket already closed');
});

const DISPOSE_GRACE_MS = 2000;

test("a dispose past its grace leaves exit 0 and the data, is logged, and sees its signal aborted", async () => {
  vi.useFakeTimers();
  try {
    let aborted = false;
    const db = defineResource({
      create: (): Db => ({ query: (sql) => [sql] }),
      dispose: (_db, { signal }) =>
        new Promise<void>(() => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    });
    const cli = createCli({
      name: "x",
      version: "1.0.0",
      commands: {
        rows: defineCommand({
          description: "Read rows.",
          input: z.object({}),
          uses: { db },
          examples: [{ input: {} }],
          run: (_input, ctx) => ctx.db.query("q"),
        }),
      },
    });
    const call = cli.run(["rows"]);
    await vi.advanceTimersByTimeAsync(DISPOSE_GRACE_MS);
    const r = await call;
    expect([r.exitCode, r.data, aborted]).toEqual([0, ["q"], true]);
    expect(r.stderr).toBe('Resource "db" was not disposed within 2000 ms; moving on.');
  } finally {
    vi.useRealTimers();
  }
});

test("replace gives ctx the fake, runs no create or dispose, and needs no variable of the resource", async () => {
  const events: string[] = [];
  const db = dbWith(events, () => {
    events.push("create");
    return { query: () => [] };
  });
  const fake: Db = { query: () => ["fake"] };
  const cli = createCli({ name: "x", version: "1.0.0", commands: { rows: rowsUsing(db) } });
  const r = await cli.run(["rows"], { resources: [replace(db, fake)] });
  expect(r.data).toEqual(["fake"]);
  expect(events).toEqual([]);
});

test("replace checks the fake against create's return type", () => {
  const db = dbWith([]);
  // @ts-expect-error query must return string[]
  replace(db, { query: () => 1 });
  replace(db, { query: () => [] });
});

interface Repo {
  readonly db: Db;
  find(id: number): string;
}

/** db, and repo built on it, each recording its create and dispose in `events`. */
function layered(events: string[]) {
  const db = defineResource({
    env: z.object({ DB_URL: z.string().describe("Database URL") }),
    errors: AUTH,
    create: (): Db => {
      events.push("create db");
      return { query: (sql) => [sql] };
    },
    dispose: () => {
      events.push("dispose db");
    },
  });
  const repo = defineResource({
    uses: { db },
    errors: { NOT_FOUND: { exit: "notFound", description: "No such row." } },
    create: (ctx): Repo => {
      events.push("create repo");
      return { db: ctx.db, find: (id) => ctx.db.query(`find ${id}`).join() };
    },
    dispose: () => {
      events.push("dispose repo");
    },
  });
  return { db, repo };
}

test("a command using repo and the db repo uses gets one db, created first and disposed last", async () => {
  const events: string[] = [];
  const { db, repo } = layered(events);
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      both: defineCommand({
        description: "Use both.",
        input: z.object({}),
        uses: { repo, db },
        examples: [{ input: {} }],
        run: (_input, ctx) => ctx.repo.db === ctx.db,
      }),
    },
  });
  expect((await cli.run(["both"], { env: DB_ENV })).data).toBe(true);
  expect(events).toEqual(["create db", "create repo", "dispose repo", "dispose db"]);
});

test("a throwing repo create disposes db and fails with repo's error, even when db's dispose throws", async () => {
  const events: string[] = [];
  const db = defineResource({
    create: (): Db => ({ query: () => [] }),
    dispose: () => {
      events.push("dispose db");
      throw new Error("db already gone");
    },
  });
  const repo = defineResource({
    uses: { db },
    errors: { NOT_FOUND: { exit: "notFound", description: "No such row." } },
    create: (ctx): Repo => {
      throw ctx.fail("NOT_FOUND", "No schema.");
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      find: defineCommand({
        description: "Find.",
        input: z.object({}),
        uses: { repo },
        examples: [{ input: {} }],
        run: (_input, ctx) => ctx.repo.find(1),
      }),
    },
  });
  const r = await cli.run(["find"]);
  expect([r.exitCode, r.error?.code]).toEqual([3, "NOT_FOUND"]);
  expect(events).toEqual(["dispose db"]);
  expect(r.stderr.split("\n")).toEqual([
    'Resource "repo.db" failed to dispose: db already gone',
    expect.stringMatching(/^\{"error":\{"code":"NOT_FOUND"/),
  ]);
});

test("a command using only repo needs db's variable and lists db's Error Codes", async () => {
  const { repo } = layered([]);
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      find: defineCommand({
        description: "Find.",
        input: z.object({}),
        uses: { repo },
        examples: [{ input: {} }],
        run: (_input, ctx) => ctx.repo.find(1),
      }),
    },
  });
  expect((await cli.run(["find"])).error?.message).toBe("Missing environment variable: DB_URL.");
  expect((await cli.run(["find", "--schema"])).data).toMatchObject({
    errors: { AUTH_REQUIRED: {}, NOT_FOUND: {} },
  });
});

test("replacing repo creates no db and needs no DB_URL", async () => {
  const events: string[] = [];
  const { repo } = layered(events);
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      find: defineCommand({
        description: "Find.",
        input: z.object({}),
        uses: { repo },
        examples: [{ input: {} }],
        run: (_input, ctx) => ctx.repo.find(1),
      }),
    },
  });
  const fake: Repo = { db: { query: () => [] }, find: () => "fake" };
  expect((await cli.run(["find"], { resources: [replace(repo, fake)] })).data).toBe("fake");
  expect(events).toEqual([]);
});

const usingBoth = (a: Resource, b: Resource) =>
  defineCommand({
    description: "Use both.",
    input: z.object({}),
    uses: { a, b },
    examples: [{ input: {} }],
    run: () => null,
  });

test("two resources declaring one variable with different schemas is a createCli issue; equal ones are one", () => {
  const declaring = (schema: z.ZodType) =>
    defineResource({ env: z.object({ DB_URL: schema }), create: () => null });
  const url = () => z.string().describe("Database URL");
  expect(() =>
    createCli({
      name: "x",
      version: "1.0.0",
      commands: { go: usingBoth(declaring(url()), declaring(url().url())) },
    }),
  ).toThrow(/go: Env variable "DB_URL" is declared with two different schemas/);
  expect(() =>
    createCli({
      name: "x",
      version: "1.0.0",
      commands: { go: usingBoth(declaring(url()), declaring(url())) },
    }),
  ).not.toThrow();
});

test("one Error Code with two Exit Classes is a createCli issue", () => {
  const failingAs = (exit: "notFound" | "failure") =>
    defineResource({ errors: { GONE: { exit, description: "Gone." } }, create: () => null });
  expect(() =>
    createCli({
      name: "x",
      version: "1.0.0",
      commands: { go: usingBoth(failingAs("notFound"), failingAs("failure")) },
    }),
  ).toThrow(
    'go: Error Code "GONE" is notFound in resource "a" and failure in resource "b"; give one code one Exit Class.',
  );
});

test("a resource that is undefined in uses, as a circular import leaves it, is a createCli issue", () => {
  const db = defineResource({ create: () => null });
  // A circular import hands the importing module undefined.
  const pending: unknown = undefined;
  const repo = defineResource({ uses: { db, cache: pending as Resource }, create: () => null });
  expect(() =>
    createCli({ name: "x", version: "1.0.0", commands: { go: usingBoth(db, repo) } }),
  ).toThrow('go: resource "b": uses key "cache" is undefined');
});

test("a refinement across two variables of one resource's env still reports its error", async () => {
  const db = defineResource({
    env: z
      .object({
        DB_USER: z.string().optional().describe("Database user"),
        DB_PASSWORD: z.string().optional().describe("Database password"),
      })
      .refine((env) => (env.DB_USER === undefined) === (env.DB_PASSWORD === undefined)),
    create: () => null,
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { go: usingBoth(db, db) } });
  const r = await cli.run(["go"], { env: { DB_USER: "ann" } });
  expect(r.error).toMatchObject({
    code: "ENV_INVALID",
    message: "Invalid environment variables: DB_USER, DB_PASSWORD.",
  });
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("create sees its own env, errors and uses, typed, and no reserved uses key", () => {
  const db = dbWith([]);
  defineResource({
    uses: { db },
    env: z.object({ CACHE_TTL: z.coerce.number().describe("Cache TTL in seconds") }),
    errors: { STALE: { exit: "retryable", description: "Cache is stale." } },
    create: (ctx) => {
      const rows: string[] = ctx.db.query("q");
      const ttl: number = ctx.env.CACHE_TTL;
      // @ts-expect-error db's variable is db's, not the cache's
      ctx.env.DB_URL;
      ctx.fail("STALE", "Stale.");
      // @ts-expect-error AUTH_REQUIRED is db's code
      ctx.fail("AUTH_REQUIRED", "No.");
      return { rows, ttl };
    },
  });
  defineResource({
    // @ts-expect-error signal is a Context field
    uses: { signal: db },
    create: () => null,
  });
});

test("a POST from create still goes out on a dry run, as a token refresh does", async () => {
  const sent: string[] = [];
  const server: typeof fetch = async (input, init) => {
    sent.push(`${init?.method} ${urlOf(input)}`);
    return Response.json({ token: "t2" });
  };
  const session = defineResource({
    create: async (ctx) => (await ctx.fetch(`${API}/token`, { method: "POST" })).status,
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      put: defineCommand({
        description: "Put.",
        input: z.object({}),
        output: z.null(),
        effect: "write",
        uses: { session },
        examples: [{ input: {} }],
        plan: () => [],
        apply: () => null,
      }),
    },
  });
  expect((await cli.run(["put", "--dry-run"], { fetch: server })).exitCode).toBe(0);
  expect(sent).toEqual([`POST ${API}/token`]);
});

test("a resource's fail with run puts Run: and that command's real path in the hint", async () => {
  const login = defineCommand({
    description: "Sign in.",
    input: z.object({ scope: z.string().optional().describe("What to ask for") }),
    output: z.null(),
    effect: "write",
    examples: [{ input: {} }],
    plan: () => null,
    apply: () => null,
  });
  const auth = defineResource({
    errors: { AUTH_REQUIRED: { exit: "permission", description: "Sign in first." } },
    create: (ctx) => {
      throw ctx.fail("AUTH_REQUIRED", "Not signed in.", {
        hint: "Sign in first.",
        run: { command: login, input: { scope: "repo read" } },
      });
    },
  });
  const show = defineCommand({
    description: "Show.",
    input: z.object({}),
    uses: { auth },
    examples: [{ input: {} }],
    run: () => null,
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: { account: { login }, show },
  });
  const r = await cli.run(["show"]);
  expect(r.exitCode).toBe(5);
  expect(r.error?.hint).toBe("Sign in first. Run: x account login --scope 'repo read'");
});

test("a resource's fail with run naming a command outside the CLI fails as OUTPUT_INVALID, naming a fail's run", async () => {
  const login = defineCommand({
    description: "Sign in.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => null,
  });
  const auth = defineResource({
    errors: { AUTH_REQUIRED: { exit: "permission", description: "Sign in first." } },
    create: (ctx) => {
      throw ctx.fail("AUTH_REQUIRED", "Not signed in.", { run: { command: login, input: {} } });
    },
  });
  const show = defineCommand({
    description: "Show.",
    input: z.object({}),
    uses: { auth },
    examples: [{ input: {} }],
    run: () => null,
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { show } }).run(["show"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.error?.message).toMatch(/A fail's run names a command that is not in this CLI/);
  expect(r.error?.message).not.toMatch(/ctx\.fail/);
});

test("a resource's create gets ctx.cli, the CLI's name and version, as a command does", async () => {
  const folder = defineResource({ create: (ctx) => `${ctx.cli.name}@${ctx.cli.version}` });
  const show = defineCommand({
    description: "Show.",
    input: z.object({}),
    uses: { folder },
    run: (_input, ctx) => ctx.folder,
  });
  const cli = createCli({ name: "acme", version: "2.1.0", commands: { show } });
  expect((await cli.run(["show"])).data).toBe("acme@2.1.0");
});

test("a dry run or a read job whose call no shell argument can carry fails before creating a resource", async () => {
  const events: string[] = [];
  const db = recordingDb(events);
  const input = z.object({ id: z.string().describe("Id") });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      add: defineCommand({
        description: "Add.",
        input,
        output: z.null(),
        effect: "write",
        uses: { db },
        examples: [{ input: { id: "a" } }],
        plan: () => ({}),
        apply: () => null,
      }),
      poll: defineCommand({
        description: "Poll.",
        input,
        output: z.string(),
        uses: { db },
        job: { done: () => true },
        examples: [{ input: { id: "a" } }],
        run: () => "done",
      }),
    },
  });
  const options = { env: DB_ENV, stdin: '{"id":"a\\u0000b"}' };
  const dryRun = await cli.run(["add", "--input", "-", "--dry-run"], options);
  const polled = await cli.run(["poll", "--input", "-"], options);
  expect([dryRun.error?.code, polled.error?.code]).toEqual(["INVALID_INPUT", "INVALID_INPUT"]);
  expect(events).toEqual([]);
});
