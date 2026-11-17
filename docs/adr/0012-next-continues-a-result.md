---
status: proposed
---

# `next` continues a result: a list page or a job still running

Amends [ADR 0007](0007-list-commands.md). `next` is the rest of this result, which is either the next page of a List Command or a job that has not finished when `--wait` runs out. It is `{ command }`, plus `cursor` for a List Command, and the framework still renders it, so it parses, matches its command's input and is safe to re-run. A job command declares `job: { resume: statusCommand }`, a `read` command with the same `output`; `ctx.poll` waits until `done` or `--wait`, then returns the latest status as data with exit 0 and `next` pointing at the status command for that job. The default wait is `DEFAULT_WAIT_S` (600 s), with no unlimited option: unattended Claude Code ends a background command after 30 minutes, and a killed command prints no `next`, so the caller would lose the job.

Waiting until done is the default because Claude Code, Codex and Gemini move a run past their own timeout to the background and report when it ends (CFA ADR 0029; Claude Code tools reference, 2026-11-17). Returning a job id at once, as the [2026-11-16 draft](../../.scratch/completion/draft-2026-11-16.md) proposed, would cost every caller a second call.

## Considered Options

- A separate signal for a running job beside `next`: rejected, the caller would learn two ways to say "run this to continue".
- Naming the status command by its path string: rejected, a typo becomes a broken `next` instead of a type error.
- Waiting with no limit: rejected for the 30-minute kill above.
- `next` pointing at any command, writes included: still rejected, as in ADR 0007.
