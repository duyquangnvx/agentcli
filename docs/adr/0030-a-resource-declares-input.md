---
status: accepted, amended by ADR 0035 and ADR 0043
---

Amended by [ADR 0035](0035-a-command-states-a-requirement-on-a-resource.md): a command may also state a Requirement on a Resource, which `create` reads in `ctx.requires`.

Amended by [ADR 0043](0043-a-resource-field-is-required-by-effect.md): `requiredOn` shows a field required on the effects that require it, while the field stays optional in the input check.

# A Resource declares input, and create sees the command's effect

Amends [ADR 0011](0011-resources-declared-per-command.md). A Resource could declare `env` but not flags, so a value only the caller can choose per call, such as which Account `auth` acts as ([ADR 0027](0027-one-token-set-per-account.md)), had to be copied into every command's input, where the Resource could not read it.

So `defineResource()` takes `input`, a Zod object whose fields join the input of every command that uses the Resource, directly or through another Resource, as its `env` joins the command's environment. Help, `--schema`, `--input`, a dry run's call and `next`, including a write job's call that checks on its job, carry them. The command's own `run`, `plan` and `apply` never see them: `create` gets their parsed values in `ctx.input`. A field the command's own input or another Resource also declares is a `createCli` issue, as a duplicate key would leave one owner unable to read its value.

`create` also gets the command's `effect` in `ctx.effect`, `read`, `write` or `destructive`, so a Resource can ask more of a call that changes data, as `auth` requires `--account` on a `write` or `destructive` command. The main entry exports the `Effect` type.

## Considered Options

- Each command declaring the field itself: rejected. The field would be copied into every command, and the Resource could not read it.
- Passing the command's whole input to `create`: rejected. A Resource would depend on fields it never declared, and help could not show which flags it reads.
- Marking the field required in the Resource's schema: rejected for `--account`. The input check would fail before the Resource runs, so the error could not name what the store holds.
