# Resources and cancellation

Status: ready-for-agent

## Why

Commands that share a database connection, a client or a lock each build and close it themselves, and a forgotten `finally` leaks it. Nothing stops a command when the harness sends SIGTERM, so a request in flight runs to its deadline. See [ADR 0011](../../docs/adr/0011-resources-declared-per-command.md), which moves to `accepted` when this lands. Sprint 6 of [the completion map](../completion/map.md).

## Decisions

### Declaring

- `defineResource({ env?, uses?, create, dispose? })`. `create(ctx)` gets the resource's own `env`, the resources in its `uses`, `log`, `fetch` and `signal`; it returns the value or a promise of it.
- `defineCommand({ uses: { db, repo }, ... })` puts `ctx.db` and `ctx.repo` on the Context that `run`, `plan` and `apply` receive, typed from `create`. A command sees only what it lists; listing a resource its dependency already uses is allowed and shares the instance.
- The command's environment is its own `env` plus every used resource's, transitively. Two schemas for one variable are a `createCli` issue. A resource referenced as `undefined` (a circular import) is a `createCli` issue.
- A command's `ctx.env` has no index signature, so a variable nobody declares is a type error. This applies to today's `env` too.
- A throwaway prototype (2026-11-17) showed the types work under `tsc --strict`, nesting included: `uses` inferred into `create` and `run`, environment joined transitively, and `Record<string, never>` stripped from an empty env with a key-remapping mapped type.

### Running

- After the environment is checked and before `plan` or `run`, each resource is created once per call, keyed by its definition, in dependency order.
- If a `create` throws, the ones already created are disposed, and the error is reported like any other.
- After the command ends, in success, failure or cancellation, `dispose` runs in reverse order. A `dispose` that throws is logged to stderr; the outcome is unchanged.
- A dry run creates resources too: `plan` often reads.

### Testing

- `cli.run(argv, { resources: [[db, fake]] })` replaces a resource by its definition. A replaced resource's dependencies are not created and its `dispose` is not called.

### Cancellation

- SIGINT and SIGTERM abort `ctx.signal`, passed to `create`, `run`, `plan` and `apply`. `ctx.fetch` combines it with its deadline.
- A request cancelled in flight is classified as a missed deadline (ADR 0004): `UNAVAILABLE` for an idempotent method, `UNANSWERED` for POST or PATCH. No new error code.
- After the first signal the command has `ABORT_GRACE_MS` (2 s), `dispose` included; past it the process exits 130 for SIGINT or 143 for SIGTERM. A second signal exits at once.

### Docs

- `docs/how-to/` gains "Share a resource between commands": a resource with `env` and `dispose`, one using another, and a fake in a test.

## Out of scope

- Middleware for telemetry or audit.
- Lazy creation.
