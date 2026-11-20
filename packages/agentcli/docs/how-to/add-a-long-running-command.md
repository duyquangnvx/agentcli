# Add a long-running command

A command that starts work on a server, such as a deploy, is a Job Command: the framework waits for the work to finish, checking on it with backoff, so you write one check and never a polling loop. A read job reports on a job; a write job starts one and hands it to a read job. Everything else about each command is as in [Add a command](add-a-command.md), and calling the server is as in [Call an API](call-an-api.md). [ADR 0012](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0012-next-continues-a-result.md) has the reasoning.

## The status, and a read job that reports it

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const API = "https://deploys.example.com";

const Deploy = z.discriminatedUnion("state", [
  z.object({ id: z.string(), state: z.literal("running"), progress: z.number() }),
  z.object({ id: z.string(), state: z.literal("succeeded"), url: z.string() }),
]);

const Failed = z.object({ id: z.string(), state: z.literal("failed"), reason: z.string() });

export const status = defineCommand({
  description: "Show a deploy, waiting until it finishes.",
  input: z.object({ id: z.string().describe("The deploy's id, as `deploy create` returned it") }),
  output: Deploy,
  positionals: ["id"],
  errors: {
    DEPLOY_FAILED: { exit: "failure", description: "The deploy finished and failed." },
  },
  job: { done: (deploy) => deploy.state !== "running" },
  examples: [{ input: { id: "d-42" } }],
  async run({ id }, ctx) {
    const body: unknown = await (await ctx.fetch(`${API}/deploys/${id}`)).json();
    const failed = Failed.safeParse(body);
    if (failed.success) {
      throw ctx.fail("DEPLOY_FAILED", `Deploy ${id} failed: ${failed.data.reason}`);
    }
    return Deploy.parse(body);
  },
});
```

- **The status union** is the command's `output`: one variant per state the job can be in. `done` takes a status as `output` parses it and says whether it is final.
- **`run` is one check.** It returns the status now; the framework calls it again until `done` is true or the wait ends. Resources and the environment are set up once per call, not once per check.
- **A failed job** is a declared error with Exit Class `failure`, thrown with `ctx.fail` from the check that sees it, so the job and its status command fail alike. Whether a failure is final or a status to keep waiting on is your choice; the framework only calls `done`.

## A write job that starts it

```ts
export const create = defineCommand({
  description: "Deploy an app and wait until the deploy finishes.",
  input: z.object({ app: z.string().describe("The app to deploy") }),
  effect: "write",
  positionals: ["app"],
  job: { resume: status },
  examples: [{ input: { app: "web" } }],
  plan: async ({ app }) => ({ deploy: app }),
  apply: async ({ deploy }, ctx) => {
    const response = await ctx.fetch(`${API}/deploys`, {
      method: "POST",
      body: JSON.stringify({ app: deploy }),
    });
    const { id } = z.object({ id: z.string() }).parse(await response.json());
    return ctx.resume({ id });
  },
});
```

- **`job: { resume: status }`** names the read job that reports on the work `apply` starts. A write job declares no `output`: its output is the status command's.
- **`apply` returns `ctx.resume(statusInput)`**, typed by the status command's input; returning anything else is a type error. The call goes on with the status command's checks for the rest of the wait. `ctx.resume` exists only on a write job's `apply`.
- **One scope serves both.** The status command's environment, Error Codes and resources join the write job's, so help and `--schema` list them on it, and a variable only the status command reads fails the call before `apply` starts the job.
- **`--dry-run`** calls only `plan`: it never starts the job or checks on it. A write job may be `destructive`, with a `target`, as any write command.

Register both commands in `createCli`. `createCli` reports a `resume` that is not a read job in the tree, `job` on a List Command, and `job: { resume }` on a read command.

## What the calling agent sees

Both commands gain `--wait <seconds>`, an integer from 0 to 600, default 600. Do not declare `wait` in `input`; `createCli` rejects it, and `run` and `plan` never see it. The wait counts from the start of the call; checks are spaced 1 s apart at first, doubling up to 10 s, and `--wait 0` checks once.

- **Done:** the final status is the data, exit 0.
- **Wait ended:** the latest status is the data, exit 0, and stderr ends with `{"next":{"command":"deploy status d-42"}}`: the status command with its input and without `--wait`. Running it waits again. On a TTY it reads `still running: deploy status d-42`.
- **SIGINT or SIGTERM while waiting** ends the same way at once, so an agent's harness that kills a long command still gets the job back. A signal before any status was seen ends as that check fails.
- **Once `apply` started the job, every failure leads back to it.** A failing check, a status the output cannot print, or a `ctx.resume` input the status command rejects or throws on ends with an Error Line whose `hint` names the status command with its input; when that call cannot be rendered, the hint names the status command and `details.job` holds the input. A failure that would be retryable exits 1 instead, since re-running the write would start a second job. A signal after the job started but before any status was seen, during `apply` or before the first check ends (past the 2 s grace if that check ignores it), exits 130 or 143 and, unlike any other cancelled call, ends stderr with a `CANCELLED` Error Line naming the status command; no check starts after it. Once a status was seen, a signal while waiting ends the call with exit 0, that status and `next`, as the wait ending does.

An agent on a harness that does not move a long command to the background, such as Codex or Gemini CLI, should pass `--wait 60` and follow `next`. A CLI with Job Commands says so in its Skill.

## A write still waiting, without a job

A write that waits on something outside the CLI, such as a person approving a sign-in in a browser, can end each call at once and ask the caller to repeat it. Its `apply` returns `ctx.again(output)`:

```ts
declare function signInState(ctx: { signal: AbortSignal }): Promise<{ approved: boolean; url: string }>;

export const login = defineCommand({
  description: "Sign in; repeat the call until the sign-in is approved.",
  input: z.object({}),
  output: z.object({ state: z.enum(["pending", "signedIn"]), url: z.string().optional() }),
  effect: "write",
  plan: () => ({}),
  apply: async (_changes, ctx) => {
    const flow = await signInState(ctx);
    if (!flow.approved) return ctx.again({ state: "pending" as const, url: flow.url });
    return { state: "signedIn" as const };
  },
});
```

- **The data is `output`**, checked against `output` like any result, and the call exits 0 with stderr ending in `{"next":{"command":"acme login"}}`: the same call, built from its input, keeping `--fields` and `--json`, without `--dry-run` or a cursor. On a TTY it reads `waiting: acme login`. When the call cannot be written as a Command Line, such as a NUL character given through `--input`, the data still prints with exit 0, and in place of `next` a log line says to repeat the call with the same input through `--input`.
- **Only a `write` command that is not a Job Command gets `ctx.again`**: a destructive repeat would need `--confirm`, and a write job already continues through `ctx.resume`. Only what the call's own `ctx.again` returned continues it: an `Again` saved from another call, or an object made to look like one, is plain data, checked against `output`.
- **`ctx.clock`** is on every Context: read the time and sleep with it, not `Date.now()` or `setTimeout`, so a test's fake clock covers the wait. `ctx.clock.now()` is wall-clock time; a Job Command's own wait runs on a monotonic clock under `main`, so a wall clock set back cannot stretch it. A wait meant to match a Job Command's uses the exported `DEFAULT_WAIT_S`.

## Testing

`cli.run(argv, { fetch, clock })` takes a fake clock, so a 600 s wait runs at once; `ctx.clock` is that clock too. Its `sleep` passes the time instead of waiting for it, and `now()` counts milliseconds since the Unix epoch, so start it at an epoch time when a command compares it with a stored one:

```ts
import type { Clock } from "@duyquangnvx/agentcli";

let now = Date.parse("2026-01-01T00:00:00Z");
const clock: Clock = {
  now: () => now,
  sleep: async (ms) => {
    now += ms;
  },
};
```

With `fetch` playing the server, as in [Test a CLI](test-a-cli.md), a test sees the final status, or the latest one and `next` when the fake server never finishes the job.
