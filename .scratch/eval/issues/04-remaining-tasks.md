# 04: The remaining tasks

Status: resolved

Built by [the eval package spec](../../eval-package/spec.md), which records where the build departs from this ticket.

**What to build:** Tasks 1 and 3–8 with their fixtures in `eval/fixtures/` and their predicates, and `ctx.log` in the example's `add` and `done`. See `../spec.md`.

**Blocked by:** 01

- [x] Each task has a fixture and a predicate; a hand-made passing and failing final state for each is scored right without running an agent
- [x] Task 5 passes with tags stored in either order
- [x] Task 7 passes on the right id whether the agent pages or makes one large call
- [x] `todo add` and `todo done` write one log line on stderr
