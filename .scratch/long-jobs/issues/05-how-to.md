# 05: How-to "Add a long-running command"

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `docs/how-to/` gains "Add a long-running command": the status as a tagged union, a read job with `done`, a write job returning `ctx.resume`, a failed job as a declared `failure` error from the status command, what the agent sees in `next`, and `--wait 60` on a harness that does not background a long command. ADR 0012 moves to `accepted`. See `../spec.md`.

**Blocked by:** 03, the docs-lint sprint (`../../docs-lint/spec.md`)

- [ ] The how-to's commands pass `checkDocs`
- [ ] Its code compiles under the repo's type check
- [ ] ADR 0012's status is `accepted`
