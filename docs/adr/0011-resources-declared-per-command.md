---
status: accepted, amended by ADR 0030 and ADR 0035
---

Amended by [ADR 0030](0030-a-resource-declares-input.md): a Resource may declare `input`, whose fields join each command that uses it as flags, as its `env` does, and `create` sees the command's `effect`.

Amended by [ADR 0035](0035-a-command-states-a-requirement-on-a-resource.md): a command may state a Requirement on a Resource it uses, which `create` reads.

# Resources are declared by the commands that use them

A value commands share and must close, such as a database connection or an API client, is a Resource: `defineResource({ env?, errors?, uses?, create, dispose? })`. A command or another resource lists the resources it needs in `uses`, and receives each as a typed field of `ctx`. A resource's environment joins the environment of each command that uses it, directly or through another resource, so `MISSING_ENV`, help and `--schema` stay per command as ADR 0003 requires. A resource's `errors` join the same way, so a code it throws, such as `AUTH_REQUIRED`, is declared on every command that can fail with it. One factory on `createCli`, as in the [2026-11-16 draft](../../.scratch/completion/draft-2026-11-16.md), would run for every command: its variables would block commands that never touch it, and a reader of a command file could not see what it depends on. `uses` costs one line per command and matches how `env` is declared.

Each call creates one instance per resource definition, in dependency order, before `plan` or `run`, and disposes them in reverse order even when the command fails or is cancelled: a resource another uses is disposed once its user is, and the others at once. The disposes share one grace after a signal, as Kubernetes' `terminationGracePeriodSeconds` bounds a pod's shutdown, so a slow command cannot use it up and several slow disposes together still end within it. A call still running 2 s after SIGINT or SIGTERM exits 130 or 143 with no Framework Line, once its resources are disposed. A `dispose` that throws is logged and never changes the outcome, because failing a write that already applied would lead the caller to run it twice (ADR 0004).

## Considered Options

- `createCli({ resource })`: rejected, for the two reasons above.
- A shared helper such as `acme(ctx)` with no framework support: rejected, each command repeats `try/finally`, a forgotten one leaks the resource silently, and tests cannot swap it.
- Creating a resource on first access: rejected, `create` would then fail halfway through a run, and the order of `dispose` would depend on the path taken.
- Middleware wrapping every command, for telemetry or audit: deferred until a CLI needs it; it wraps a run rather than supplying a value.
