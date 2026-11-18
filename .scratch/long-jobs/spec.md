# Long jobs

Status: ready-for-agent

Built by [the kernel spec](../kernel/spec.md), which takes all of it except the testkit's `job-wait` check as input; its tickets here are replaced by the kernel's slices.

## Why

A command that starts work on a server, such as a deployment, either blocks with no limit or leaves each author to write a polling loop and a way back to the job. The framework drives the polling, so the loop, the backoff and the way back are written once. See [ADR 0012](../../docs/adr/0012-next-continues-a-result.md), which moves to `accepted` when this lands. Sprint 7 of [the completion map](../completion/map.md); it depends on Sprint 6's `ctx.signal` and cancellation grace ([resources](../resources/spec.md)).

## Decisions

### Declaring

- A read job is a `read` command with `output` and `job: { done(status) }`. `run` makes one check and returns the status; the framework calls `run` again with backoff until `done(status)` or the wait ends. Resources are created once per call, not per check.
- A write job is a `write` or `destructive` command with `job: { resume: statusCommand }`. `apply` starts the job and returns `ctx.resume(statusInput)`, typed by the status command's input, as `ctx.page` is returned by a List Command. The framework then runs the status command's checks under the remaining wait. The write job declares no `output`: its output is the status command's, which satisfies `createCli`'s rule that a `write` or `destructive` command declares `output` ([target](../target/spec.md)).
- A write job's environment, Error Codes and Resources join its status command's, as a used Resource's do ([resources](../resources/spec.md)): one scope serves `apply` and the checks, help and `--schema` list the status command's codes on the write job, and a variable only the status command needs fails before `apply` starts the job.
- `ctx.resume` exists only on a write job's `apply` context, and `apply` must return it (`@ts-expect-error` otherwise).
- `createCli` reports a `resume` that is not a read job in the tree, `job` on a List Command, and `job: { resume }` on a `read` command.
- A failed job is the author's choice. The how-to's default: the status command throws a declared error with Exit Class `failure` (`ctx.fail`), so the job and its status command fail alike.

### Waiting

- A Job Command gains `--wait <seconds>` through its input, as `limit` is added to a List Command, so `wait` is reserved only there; `run` does not see it. Help lists it with its default.
- `--wait` is an integer from 0 to `MAX_WAIT_S`, default `DEFAULT_WAIT_S`; both are 600, so `--wait` can only lower the wait. Anything else is a usage error. `--wait 0` is exactly one check, no sleep.
- The wait counts from the start of the call. Checks are spaced from `POLL_START_MS` (1 s), doubling up to `POLL_MAX_MS` (10 s); the last sleep is clipped to the time left, so no check starts after the wait ends.
- Done: the final status is the data, exit 0, no `next`.
- Wait ended: the latest status is the data, exit 0, and `next` is `{ command }` naming the status command with its input, `--wait` dropped. A read job's status command is itself with unchanged input. Because the status command is a job, running `next` waits again and hands `next` back while still running.
- A dry run calls only `plan`; it never starts the job or checks it.

### Never losing the job

- SIGINT or SIGTERM while waiting ends like a wait that ran out: the sleep ends at once, a check in flight is abandoned, and the latest status seen is the data with `next`, exit 0, within `ABORT_GRACE_MS`.
- A signal before any status was seen, or a check that fails, ends as that failure with its Error Line ([resources](../resources/spec.md) cancellation). After a write job's `apply` returned, that Error Line's `hint` names the status command, rendered by the Command Line module. A read job's way back is the same call.

### `next`

- `next` becomes `{ command, cursor? }`: `cursor` only for a List Command. `RunResult.next` and `OUTPUT_CONTRACT` follow. A TTY prints `still running: <command>` for a job and `more: <command>` for a list.

### Testing

- The example CLI has no long job; tests use a fixture CLI in `test/` with a fake server through `RunOptions.fetch`.
- `--schema` marks a Job Command with `job: { resume: "<path>" }`, its own path for a read job.
- The testkit ([testkit](../testkit/spec.md)) appends `--wait 0` to every Job Command it runs. Its `job-wait` check runs read jobs with `--wait 0` and write jobs only with `--dry-run`; each must end within `JOB_WAIT_DEADLINE_MS` (40 s, above `ctx.fetch`'s 30 s deadline), and a `next`, when present, names a read job in `--schema`.

### Docs

- `docs/how-to/` gains "Add a long-running command": the status union, a read job with `done`, a write job returning `ctx.resume`, a failed job as a declared error, and the agent's view of `next`. It tells an agent on a harness that does not move a long command to the background (Codex, Gemini CLI, below) to pass `--wait 60`, and a CLI with Job Commands says the same in its Skill.

### Harnesses

The default wait stays 600 s, fitted to Claude Code first. A harness that kills the command relies on "Never losing the job"; one that sends SIGKILL skips it, losing the latest status and the `next` back to the job ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)).

- Claude Code moves a foreground command past its 120 s timeout to the background and reports when it ends; unattended in `-p` it stops a background command after 10 minutes, and with `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` it stops it at the timeout ([tools reference](https://code.claude.com/docs/en/tools-reference.md), "Time limit for background commands").
- Codex returns after a yield time with a session id; the command keeps running only while the model polls it with `write_stdin` ([openai/codex#13733](https://github.com/openai/codex/issues/13733)).
- Gemini CLI documents only `&` backgrounding, no move to the background on timeout ([shell tool](https://geminicli.com/docs/tools/shell), [google-gemini/gemini-cli#3375](https://github.com/google-gemini/gemini-cli/issues/3375)).

## Out of scope

- Jobs that run locally in the background: the process ends with the call.
- Polling at an interval the server dictates, as a device-flow token endpoint does: [sign-in](../sign-in/spec.md) keeps its own loop.
- Eval tasks per harness: added with those harnesses ([eval](../eval/spec.md)).
