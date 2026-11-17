# 05: How-to "Add a long-running command"

Status: ready-for-agent

**What to build:** `docs/how-to/` gains "Add a long-running command": the status as a tagged union, a read job with `done`, a write job returning `ctx.resume`, a failed job as a declared `failure` error from the status command, and what the agent sees in `next`. ADR 0012 moves to `accepted`. See `../spec.md`.

**Blocked by:** 03, the docs-lint sprint (`../../docs-lint/spec.md`)

- [ ] The how-to's commands pass `checkDocs`
- [ ] Its code compiles under the repo's type check
- [ ] ADR 0012's status is `accepted`
