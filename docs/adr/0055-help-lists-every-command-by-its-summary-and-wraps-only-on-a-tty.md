---
status: accepted
---

# Help lists every command by its Summary and wraps only on a TTY

Root and group help list every command under them, grouped by the first word of its path, each on one line with its Summary; a command's description appears only in its own help ([duyquangnvx/issues#565](https://github.com/duyquangnvx/issues/issues/565)). Help wraps to the terminal's width, capped at 100, only when stdout is a TTY; piped, each row stays one line. Both depart from what most CLI frameworks do ([research](../research/cli-help-conventions.md)) because an agent reads help through a pipe: it sees every command in one call, and gets each flag or command as one line it can grep, without wrapped fragments or indentation to pay for.

## Considered Options

- Listing only groups at the root, as cobra (`gh`) and oclif do: rejected. Each group would need a Summary of its own in the Command Tree, and an agent would spend a call per group to find a command; with one-line Summaries, the full list stays short.
- Wrapping piped help at a fallback width, as clap (100) and click (80) do: rejected. A wrapped description splits across lines, so a grep for a flag returns half its text.
