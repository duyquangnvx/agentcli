---
status: accepted
---

# A flag that is not an array is given once

A flag that does not take several values, whether a scalar, an object, a boolean switch (`--draft --no-draft`, even `--draft --draft`) or one the framework adds, such as `--fields`, `--limit`, `--confirm` of a scalar Target or `--json`, fails `REPEATED_FLAG` (exit 2) naming the flag when a call gives it twice, before the command runs. Before this the last value won, as in git and cobra, so `--values '{"name":"a"}' --values '{"x":1}'` silently dropped `name`: an agent that repeats array flags repeats these too and loses input without any sign. An array flag and a record flag still repeat ([ADR 0008](0008-commas-split-array-flags.md), [ADR 0042](0042-a-record-flag-takes-key-value-pairs.md)), and a record flag that gives one key twice fails `REPEATED_FLAG` the same way, naming the flag and the key. A field given both as a positional and as its flag (`add A --title B`) is given twice too and fails the same way; an array positional and its array flag merge, as two occurrences of the flag do. The `--help` that the `help <command>` alias reads as is not one the caller gave, so `help add --help` still prints help.

## Considered Options

- Last-wins by default, with a per-field opt-in that makes a repeat an error: rejected. Every CLI author would have to learn and choose it, and a command that forgets loses input the same silent way (the reasoning of [ADR 0036](0036-commas-split-array-positionals.md)).
- Refusing only a repeat with a different value, or exempting switches: rejected. The rule would take more than one sentence in the Contract, and `--draft … --no-draft` is the same contradiction as two scalar values.
- Reusing `INVALID_INPUT` or `UNEXPECTED_ARGUMENT`: rejected. The first reads as a schema failure and the second as a stray word; a caller fixes a repeated flag differently from both.
