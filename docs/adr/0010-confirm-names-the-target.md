---
status: accepted
---

# A destructive command is confirmed by naming its Target, not by `--yes`

A `destructive` command declares one input field as its Target, and runs only when `--confirm` repeats that field's value: `todo remove 3 --confirm 3`. `--confirm` is parsed through the Target field's own schema, commas splitting an array as in ADR 0008, and compared deep-equal, so `remove 3 4 5 --confirm 3,4,5` deletes three items and an array is matched in order. An object Target is a `createCli` issue. A Target may arrive through `--input`, but `--confirm` still restates it on the command line. A command that deletes everything, such as `clear`, still names its scope as its Target (`clear --list inbox --confirm inbox`), since wiping everything is where a wrong scope costs most. `--yes` is gone. Agents add `--yes` by reflex once they have seen it, so it confirms nothing; repeating the Target makes the caller state again what it is about to change, and a mismatch between the two stops the call. Every dry run ends stderr with `{"dryRun":{"command":…}}`, the exact call to run for real (with `--confirm` for a `destructive` command), so the agent that previewed does not assemble the confirmation itself. Nothing else hands back a ready-to-run destructive call: a destructive command's help examples show the `--dry-run` form, since an agent copies an example as written. This guards against a wrong choice, not against an agent set on deleting; the real limit is the token's permissions.

## Considered Options

- Keep `--yes`: rejected, it is typed by habit and says nothing about what is deleted.
- Several Target fields per command, joined in `--confirm`: deferred until a CLI needs app and environment together.
- Requiring a Target on every `write` command: rejected, commands with a single store would invent one. For `destructive` that cost is accepted.
- `--confirm <command name>` when a command has nothing to name: rejected, a constant is learned by reflex like `--yes`.
- A dry-run line only for `destructive`, `true` for `write`: rejected, every reader would handle a union for no gain.
- Echoing the Target on stdout after a write: rejected, ADR 0006 keeps stdout for data, and the caller just typed it. Instead every `write` and `destructive` command declares an `output`, a `createCli` issue otherwise (ADR 0002), so a success says what changed rather than exiting 0 with `null`.
