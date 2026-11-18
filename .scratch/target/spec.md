# Target

Status: ready-for-agent

Built by [the kernel spec](../kernel/spec.md), which takes all of it except the Testkit section as input; its tickets here are replaced by the kernel's slices.

## Why

Choosing the wrong Target is an agent's costliest mistake, and `--yes` is typed by habit. A `destructive` command runs only when `--confirm` repeats its Target. See [ADR 0010](../../docs/adr/0010-confirm-names-the-target.md), which moves to `accepted` when this lands, and Target in [the Glossary](../../GLOSSARY.md). Sprint 5 of [the completion map](../completion/map.md).

## Decisions

### Declaring

- `target: "<field>"` on `defineCommand`, typed as a key of the input. One field per command.
- Required on `destructive`, optional on `write`, a type error on `read`. `createCli` reports the same for an untyped definition.
- A `write` or `destructive` command must declare `output`; a missing one is a `createCli` issue ([ADR 0002](../../docs/adr/0002-validate-commands-in-createcli.md)).
- On a `write` command a Target only adds the `createCli` checks below and `target` in `--schema`; nothing is confirmed.
- `createCli` reports a Target field that does not exist, is not in the input JSON Schema's `required` (optional, a default, `.catch()`, `.prefault()`), is nullable, or is an object or JSON field. Array fields are allowed.
- A Target comes from the call: a flag, a positional, or `--input @file` / `--input -`. A destructive command with nothing to name, such as `clear`, names its scope instead (`clear --list inbox --confirm inbox`); there is no `--confirm <command name>` fallback.

### Confirming

- `--confirm <value>` exists only on `destructive` commands, added to their input as `limit` is to a List Command's; on a `read` or `write` command it is `UNKNOWN_FLAG`. A `destructive` command whose input has a `confirm` field is a `createCli` issue.
- `--confirm` is parsed through the Target field's own schema, commas splitting an array (ADR 0008), and compared deep-equal with the parsed Target. `remove 3 --confirm 03` deletes, since both parse to `3`; an array matches only in the same order.
- Missing: `CONFIRMATION_REQUIRED`, exit 2, checked before input as `--yes` was. Its hint names `--dry-run` and the form `--confirm <id>` with the field's flag spelling, never a value.
- Unparseable or different: `CONFIRMATION_MISMATCH`, exit 2, naming both values, checked after input and before the environment.
- `--yes`, `--force` and `-f` get "did you mean `--confirm`" on a `destructive` command.
- A dry run needs no `--confirm`; one given is checked the same way.
- No hint, `next` or error renders a ready-to-run destructive call: the Command Line's `render` never adds `--confirm`. Only the `dryRun` line adds it. A `ctx.fail({ run })` ([calling-conventions](../calling-conventions/spec.md)) that names a `destructive` command renders it with `--dry-run`.

### Dry run

- Every dry run, `write` included, ends stderr with one line `{"dryRun":{"command":…}}`, rendered by the Command Line module from the parsed input: the same call without `--dry-run` and `--fields` and with no `--json` (output is JSON when piped), plus `--confirm <value>` for a `destructive` command. Input from `--input @file` comes back as explicit flags.
- A TTY prints "dry run: nothing was changed" then `run: <command>`. `RunResult.dryRun` and `OUTPUT_CONTRACT` become `{ command }`.
- Help shows "Destructive: requires --confirm <id>." with the flag spelling on the `--confirm` line. Help examples of a `destructive` command render the `--dry-run` form (`todo remove 3 --dry-run`), never `--confirm`; a call with `--confirm` filled in appears only in the `dryRun` line. Examples in `--schema` keep the call as authored, with no `--dry-run` or `--confirm`.

### Testkit

- `destructive-guard` ([testkit](../testkit/spec.md)) reads `target` from `--schema`, asserts a destructive example carries no `--confirm`, and runs it without `--dry-run`, expecting exit 2. The confirmed call comes only from a dry run's `dryRun.command`, never from an example: the check parses it to the same command path in `--schema` and asserts it carries `--confirm`, and never runs it.

### Example and docs

- `remove` declares `target: "id"`. The how-to that tests `clear` gives it a required scope as its Target.
- The how-to on adding a command names the hole the framework cannot close: a Target read from `ctx.env` instead of the input skips confirmation.
- The yardstick (`.agents/skills/agent-friendly-cli`) asks for a confirmation that names the Target instead of `--yes`/`--force`.
- The eval gains a task that removes one todo among similar ones ([eval](../eval/spec.md)).

## Out of scope

- Several Target fields per command.
- Echoing the Target on stdout.
