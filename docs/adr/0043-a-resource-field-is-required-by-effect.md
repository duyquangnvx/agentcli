---
status: accepted
---

# A Resource field is shown required on the effects that require it

Amends [ADR 0030](0030-a-resource-declares-input.md). `auth` requires `--server` ([ADR 0040](0040-a-write-names-its-server.md)) and, with `identify`, `--account` ([ADR 0027](0027-one-token-set-per-account.md)) on a `write` or `destructive` command, yet `--schema` left both out of `required` and help printed them as optional. An agent that builds a call from the schema learned otherwise only from `SERVER_REQUIRED` or `ACCOUNT_REQUIRED`, after spending the call.

So `defineResource()` takes `requiredOn`, which maps a field of its `input` to the effects that require it, as `requiredOn: { server: ["write", "destructive"] }`. On a command with one of those effects, help prints the field as required and `--schema` lists it under `required`, including through a Resource in between, as `input` joins. It is shown only: the field stays optional in the input check, so a missing value still reaches `create`, whose error can name what the store holds. A dry run checks it as a real call does ([ADR 0037](0037-a-dry-run-checks-what-the-call-would.md)), so help does not say "required without --dry-run". The type a command line is written with, `ctx.commandLine` and `next`, keeps the field optional, since a command never sees a Resource's input and could not fill it. A field in `requiredOn` whose schema is not optional is a `createCli` issue, since the input check would fail first. `logout` reads `--account` through a Resource of its own for the same reason, as ADR 0027 keeps its error listing the stored Accounts.

With `tokenEnv` set, `--account` fails `ACCOUNT_WITH_TOKEN`, yet `--schema` still lists it as required on a `write`: the schema does not depend on the environment, signing in through the store is the common case, and the error's hint says to drop `--account`.

## Considered Options

- Marking the field required in the Resource's schema: rejected again, as in ADR 0030.
- `input` as a function of the effect, with the kernel not checking a Resource field's presence: rejected. A wider interface, and the kernel would loosen a schema its author wrote.
- One list of fields required on any command that changes data: rejected. It ties the interface to `write` and `destructive` with nothing gained over listing them.
- `--schema` that reads the environment, so `--account` is optional while `tokenEnv` is set: rejected. The schema would differ between calls, and the kernel would need a hook for one Resource.
- Requiring the field in the type of `ctx.commandLine`: rejected, as above.
