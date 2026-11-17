# Long jobs

Status: ready-for-agent

## Why

A command that starts work on a server, such as a deployment, either blocks with no limit or leaves each author to write a polling loop and a way back to the job. See [ADR 0012](../../docs/adr/0012-next-continues-a-result.md), which moves to `accepted` when this lands. Sprint 7 of [the completion map](../completion/map.md).

## Decisions

### Declaring

- `job: { resume?: statusCommand }` on `defineCommand`. `resume` defaults to the command itself. It must be a `read` command in the tree whose `output` equals the job command's; `createCli` reports otherwise, and a mismatched `output` is a type error where it can be.
- A job command gains `--wait <seconds>`, default `DEFAULT_WAIT_S` (600). `--wait 0` returns at once. There is no unlimited value.
- `ctx.poll` exists only on a job command's context, as `ctx.page` does on a List Command.

### Polling

- `ctx.poll(check, { done, resume })` calls `check` until `done(status)` or the wait runs out, starting at `POLL_START_MS` (1 s) and backing off to `POLL_MAX_MS` (10 s). `resume` is typed as the status command's input; it may be omitted when `resume` is the command itself and the input is unchanged.
- It stops when `ctx.signal` aborts (ADR 0011's cancellation applies).
- Wait run out: the latest status is the data, exit 0, and `next` is `{ command }` for the status command with `resume` as its input, `--wait` dropped.
- `output` is the job's status, which the author models as a tagged union such as `running | succeeded | failed`. A failed job is the author's call: a `failed` status as data, or a thrown `CliError`.
- A dry run calls only `plan`; it never polls.

### `next`

- `next` becomes `{ command, cursor? }`: `cursor` only for a List Command. `RunResult.next` follows; TTY prints `more: <command>` for both.

### Testing

- The example CLI has no long job; tests use a fixture CLI in `test/` with a fake server through `RunOptions.fetch`.
- The testkit adds `job-wait`: a job command called with `--wait 0` returns within `STDIN_DEADLINE_MS`, and its `next`, when present, names a `read` command in `--schema`.
- `--schema` marks a job command with `job: { resume: "<path>" }`.

### Docs

- `docs/how-to/` gains "Add a long-running command": the status union, `job`, `ctx.poll`, and the agent's view of `next`.

## Out of scope

- Jobs that run locally in the background: the process ends with the call.
