---
status: accepted
---

# A failed write carries its Applied Part

A write that applies in batches must tell its caller which items it had written when an error stopped it, whatever raised that error ([duyquangnvx/issues#511](https://github.com/duyquangnvx/issues/issues/511)). So a `write` or `destructive` command may declare an `applied` schema, published in `--schema` and help, and report its Applied Part from `apply` through `ctx.applied(value)`, each call replacing the last. Every Error Line that ends such a call, whether a framework code, a declared code, `INTERNAL`, or the `CANCELLED` written past the Cancel Grace, carries the last value under a top-level `applied` key, and its hint gains one fixed sentence saying how to finish. The failure keeps its own code, Exit Class and details, such as `retryAt`. A value that fails the schema is left out, with a stderr line saying why, as details that cannot be serialised are. Once `apply` returns, the changes are done and the value is dropped, so neither a call that succeeds or returns `ctx.again` nor a failure after `apply`, such as data that fails `output`, carries it. Adding a key to the Error Line is a Contract change, so this is hard to reverse.

The failure keeps its Exit Class, `retryable` included, unlike [`startedFailure`](../../packages/agentcli/src/errors.ts), which turns a retryable failure of a started job into `failure`. An Effect does not say whether a write is idempotent, since `write` covers both a `set` and a `create`, so the framework cannot tell whether re-running the whole call is safe. The docs say that a re-run is safe only for an idempotent write, and that otherwise the caller re-runs with only the items `applied` leaves out. A request that lost its answer is still `UNANSWERED`, as `ctx.fetch` decides.

## Considered Options

- Letting a command extend a framework error with its own `details` and `hint`, through `ctx.fail(error, …)` or an exported `withDetails`: rejected. Every batch command would repeat the same `catch`, it needs a rule for keys that clash with the framework's, and the report is lost when the command crashes, since `INTERNAL` carries no details from the command.
- Nesting the Applied Part inside `details`, as `{ applied, error }` the way `startedFailure` nests a job: rejected. `retryAt` would move depending on whether the command reported anything.
- Accumulating the values passed to `ctx.applied`: rejected. The framework would have to assume a shape and know how to merge it; the command knows its own.
