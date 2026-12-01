---
status: accepted, amended by ADR 0037
---

Amended by [ADR 0037](0037-a-dry-run-checks-what-the-call-would.md): a Dry Run also makes every check the call makes before its first change, such as the sign-in.

# Dry run via plan/apply, not a ctx.dryRun flag

Commands whose effect is `write` or `destructive` define `plan(input, ctx) → changes` and `apply(changes, ctx) → output` instead of `run`; a dry run calls only `plan`. A `ctx.dryRun` flag would be a smaller interface, but a command that forgets to check it writes for real during a dry run, and an agent that trusted the preview acts on false information. Splitting the phases lets the framework guarantee a dry run never writes, and `apply` receiving only `changes` keeps the preview a complete record of what will happen.

`ctx.fetch` in `plan` refuses any method that is not safe under RFC 9110 (only GET, HEAD, OPTIONS and TRACE pass) and fails the call as a bug before sending, in a normal run as well, so the author sees it on the first run rather than in a dry run that wrote. A read the server only takes as POST, such as a GraphQL query, cannot run in `plan`.

The same guard covers clients a Resource builds (ADR 0011): `create` receives a `fetch` that refuses unsafe methods while `plan` runs, so a client cannot write during a dry run behind `ctx.fetch`'s back. Work a Resource must do with an unsafe method, such as refreshing a sign-in token (ADR 0013), happens in `create`, before `plan` starts, and runs on a dry run too: a dry run never carries out the command's own effect, while keeping a credential alive is upkeep the next call needs anyway.

## Considered Options

- `ctx.dryRun` checked inside `run`: rejected, the guarantee rests on every author remembering.
- `ctx.dryRun` plus a lint rule requiring `dryRun: true`: rejected, lint can check the declaration but not the behavior.
- Letting `plan` send any method: rejected, a POST from `plan` would write during a dry run.
- A per-request override for a POST that only reads: deferred until a command needs one.
