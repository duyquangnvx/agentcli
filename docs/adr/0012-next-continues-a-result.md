---
status: proposed
---

# `next` continues a result: a list page, a job still running, or a call to repeat

Amends [ADR 0007](0007-list-commands.md). `next` is the rest of this result: the next page of a List Command, a job that has not finished when its wait runs out, or the same call again when the work waits on something outside the CLI, such as a person approving a sign-in (ADR 0013). It is `{ command }`, plus `cursor` for a List Command, and the framework renders it, so it parses, matches its command's input and is safe to re-run. Repeating a call the caller already chose is no new decision, so `next` may name the same command with unchanged input, writes included.

The framework drives a job; the author declares when it is done. A `read` job declares `job: { done(status) }`, and the framework calls `run` again with backoff until `done` or the wait ends. A `write` job declares `job: { resume: statusCommand }`, a `read` job command for the same job, and `apply` returns `ctx.resume(statusInput)`; the framework continues with the status command's loop for the rest of the wait, so the write's output is the status command's by construction. When the wait ends, or SIGINT or SIGTERM arrives while waiting, the call prints the latest status as data, `next` pointing at the status command, and exits 0, so the caller never loses the job. A job that failed is the status command's to report, by default as a declared error.

The wait defaults to `DEFAULT_WAIT_S` (600 s), and `--wait <s>` can only lower it. Claude Code ends an unattended background command after 10 minutes in `-p`, and a killed command prints no `next`; a longer job costs one more call through `next`.

Waiting until done is the default because Claude Code moves a run past its 120 s timeout to the background and reports when it ends (Claude Code tools reference, 2026-11-17). Codex keeps such a command only while the model polls it, and Gemini CLI documents no automatic backgrounding, so for them the `next` after the wait is the fallback. A harness that kills a run with SIGKILL before the wait ends loses the job's `next`; the default favours Claude Code, and the eval measures whether it should drop. Returning a job id at once, as the [2026-11-16 draft](../../.scratch/completion/draft-2026-11-16.md) proposed, would cost every caller a second call.

## Considered Options

- A separate signal beside `next`, such as `then` for a pending sign-in: rejected, the caller would learn two ways to say "run this to continue".
- `ctx.poll` called by the author: rejected, every job would repeat the loop, the done test and the failure handling, and a status command that did not wait would break the chain of `next`.
- Naming the status command by its path string: rejected, a typo becomes a broken `next` instead of a type error.
- Waiting with no limit, or a `--wait` above the default: rejected for the 10-minute kill above.
- `next` pointing at a different command that writes: still rejected, as in ADR 0007.
