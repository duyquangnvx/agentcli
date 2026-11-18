# Resources and cancellation

Status: ready-for-agent

Built by [the kernel spec](../kernel/spec.md), which takes all of it as input; its tickets here are replaced by the kernel's slices.

## Why

Commands that share a database connection, a client or a lock each build and close it themselves, and a forgotten `finally` leaks it. Nothing stops a command when the harness sends SIGTERM, so a request in flight runs to its deadline. See [ADR 0011](../../docs/adr/0011-resources-declared-per-command.md), which moves to `accepted` when this lands. Sprint 6 of [the completion map](../completion/map.md).

## Decisions

### Declaring

- `defineResource({ env?, errors?, uses?, create, dispose? })`. `create(ctx)` gets the resource's own `env`, the resources in its `uses`, `log`, `fetch`, `signal`, and `fail` typed by the resource's own `errors`; it returns the value or a promise of it.
- `dispose(value, { log, signal })` gets the value `create` returned.
- `defineCommand({ uses: { db, repo }, ... })` puts `ctx.db` and `ctx.repo` on the Context that `run`, `plan` and `apply` receive, typed from `create`. A command sees only what it lists; listing a resource its dependency already uses is allowed and shares the instance.
- A `uses` key that names one of the Context's own fields (`env`, `log`, `fetch`, `openFile`, `signal`, `fail`, `cli`, `page`, `resume`, `again`) is a type error and a `createCli` issue.
- The command's environment is its own `env` plus every used resource's, transitively. Variables are compared by their JSON Schema, so two equal declarations are one; two different schemas for one name are a `createCli` issue. Each schema is parsed separately and missing or invalid names are reported together, so a refinement across one schema's variables keeps working.
- The env file (ADR 0005) is read when the joined environment is non-empty.
- A resource's `errors` join every command that uses it, directly or through another resource, as its `env` does: help and `--schema` list them on the command, and `ctx.fail` and the testkit's `undeclared-code` count them as declared. One code declared with two Exit Classes is a `createCli` issue.
- A resource referenced as `undefined` (a circular import) is a `createCli` issue.
- A command without `env` gets a `ctx.env` with no index signature, so reading a variable nobody declares is a type error.
- Resources get no config folder: it stays internal to `src/home.ts`, used by the env file, setup and sign-in.
- A throwaway prototype (2026-11-17) showed the types work under `tsc --strict`, nesting included: `uses` inferred into `create` and `run`, environment joined transitively, and `Record<string, never>` stripped from an empty env with a key-remapping mapped type.

### Running

- After the environment is checked and before `plan` or `run`, each resource is created once per call, keyed by its definition, in dependency order. A dry run creates resources too: `plan` often reads.
- `create`'s `fetch` is phase-aware: it sends any method while `create` runs and in `run` or `apply`, and is read-only while `plan` runs, as `ctx.fetch` is ([ADR 0001](../../docs/adr/0001-dry-run-via-plan-apply.md)). A client built in `create` that POSTs from `plan` fails `UNSAFE_METHOD_IN_PLAN`, so a dry run never writes through a resource.
- "A dry run never writes" covers the command's own effect, not credential upkeep: `create` runs on a dry run with any method, so a token refresh (a POST) in it still happens ([sign-in](../sign-in/spec.md)).
- If a `create` throws, the ones already created are disposed and the `create` error is reported; a `dispose` that throws during that cleanup is logged.
- `dispose` always runs, in reverse order, after the command ends in success, failure (a `CliError` or any other throw) or cancellation. Each gets `DISPOSE_GRACE_MS` (2 s); a `dispose` that throws or runs past it is logged to stderr, and the outcome is unchanged.

### Testing

- `cli.run(argv, { resources: [replace(db, fake)] })` replaces a resource by its definition. `replace` checks `fake` against `create`'s return type.
- A replaced resource, and the resources only it uses, are not created or disposed, and their variables are not required.
- `cli.run(argv, { signal })` cancels a call in-process; the signal's `reason` names `SIGINT` or `SIGTERM`.

### Cancellation

- `main()` turns SIGINT and SIGTERM into an abort of `RunOptions.signal`, installing its handlers per call and removing them after. `ctx.signal` follows it and is passed to `create`, `run`, `plan` and `apply`. `ctx.fetch` combines it with its deadline.
- A request cancelled in flight is classified as a missed deadline (ADR 0004): `UNAVAILABLE` for an idempotent method, `UNANSWERED` for POST or PATCH. No new error code.
- A signal before or between `create` calls starts no further `create`; what was created is disposed.
- A call that ends within `ABORT_GRACE_MS` (2 s) of the signal returns its own outcome and Error Line. Past it, `dispose` runs under its own grace while the command may still be pending, and the call exits 130 for SIGINT or 143 for SIGTERM with no Error Line; `cli.run` returns that `exitCode` instead of exiting. A second signal exits at once, skipping `dispose`. This rule goes into [v1's](../v1/spec.md) `docs/contract.md`.
- A Job Command follows [long-jobs](../long-jobs/spec.md): once its write has started, a cancelled call leads back to the job through `next` or its hint, never to a re-run of the write.

### Docs

- `docs/how-to/` gains "Share a resource between commands": a resource with `env`, `errors` and `dispose`, one using another, and a fake in a test.

## Out of scope

- Middleware for telemetry or audit.
- Lazy creation.
