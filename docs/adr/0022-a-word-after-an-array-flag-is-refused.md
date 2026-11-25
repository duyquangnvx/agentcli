---
status: accepted
---

# A word after an array flag's value is refused

A bare word right after an array flag's value, as in `todo add --tags home food` or `--tags=home food`, fails with `UNEXPECTED_ARGUMENT`. Before this, the word quietly became a positional, so `food` was written as the todo's title: agents read `--tags <string>...` as space-separated values and the call succeeded with the wrong input. The hint names the flag and the forms that work, repeating it, commas ([ADR 0008](0008-commas-split-array-flags.md)), a JSON array for an item holding a comma, and `--` before a word that is a positional. The rule holds for every array field, `--confirm` of an array Target included, and for commands whose last positional is an array. A word after `--`, or after another flag in between, is read as before, and a rendered Command Line puts its positionals first, so it still parses back to its input.

## Considered Options

- Only a better hint for the `UNEXPECTED_ARGUMENT` that already fires when a command takes no positionals: rejected, a command with a positional still takes the word silently.
- An array flag takes every following word up to the next flag: rejected, a word after it can no longer be a positional, and it adds a third way to pass several values beside ADR 0008's two.
