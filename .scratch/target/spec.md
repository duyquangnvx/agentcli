# Target

Status: ready-for-agent

## Why

Choosing the wrong Target is an agent's costliest mistake, and `--yes` is typed by habit. A `destructive` command now runs only when `--confirm` repeats its Target. See [ADR 0010](../../docs/adr/0010-confirm-names-the-target.md), which moves to `accepted` when this lands. Sprint 5 of [the completion map](../completion/map.md).

## Decisions

### Declaring

- `target: "<field>"` on `defineCommand`, typed as a key of the input. One field per command.
- Required on `destructive`, optional on `write`, a type error on `read`. `createCli` reports the same for an untyped definition.
- `createCli` reports a Target field that does not exist, is optional, or has a default. A Target always comes from the call, never from a default or the env file.

### Confirming

- `--confirm <value>` replaces `--yes` as a global flag of `destructive` commands.
- Missing: `CONFIRMATION_REQUIRED`, exit 2, hint naming `--dry-run` and the `--confirm` form.
- Different from the Target field's value: `CONFIRMATION_MISMATCH`, exit 2, naming both values.
- `--yes`, `--force` and `-f` get "did you mean `--confirm`" on a `destructive` command.
- A dry run needs no `--confirm`.

### Dry run

- The dry run of a `destructive` command ends stderr with `{"dryRun":{"command":"todo remove 3 --confirm 3"}}`, rendered by the Command Line module; a TTY prints `run: <command>`. A `write` command's dry run keeps `{"dryRun":true}`. `RunResult.dryRun` follows.
- Help shows "Destructive: requires --confirm <field>."
- Rendered examples of a `destructive` command add `--confirm <value>` instead of `--yes`.

### Example and eval

- `remove` declares `target: "id"`.
- The eval's task 3 is now scored with the dry-run-then-confirm flow in mind; no new list concept is added to the example.

## Out of scope

- Several Target fields per command.
- Echoing the Target on stdout.
