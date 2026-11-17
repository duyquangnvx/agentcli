---
status: proposed
---

# A destructive command is confirmed by naming its Target, not by `--yes`

A `destructive` command declares one input field as its Target, and runs only when `--confirm` repeats that field's value: `todo remove 3 --confirm 3`. `--yes` is gone. Agents add `--yes` by reflex once they have seen it, so it confirms nothing; repeating the Target makes the caller state again what it is about to change, and a mismatch between the two stops the call. A dry run of a `destructive` command ends stderr with `{"dryRun":{"command":…}}`, the exact call to run for real, so the agent that previewed does not assemble the confirmation itself. This guards against a wrong choice, not against an agent set on deleting; the real limit is the token's permissions.

## Considered Options

- Keep `--yes`: rejected, it is typed by habit and says nothing about what is deleted.
- Several Target fields per command, joined in `--confirm`: deferred until a CLI needs app and environment together.
- Requiring a Target on every `write` command: rejected, commands with a single store would invent one.
- Echoing the Target on stdout after a write: rejected, ADR 0006 keeps stdout for data, and the caller just typed it.
