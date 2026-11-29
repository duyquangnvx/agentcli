---
status: accepted
---

# Command Lines are POSIX sh words

Every Command Line agentcli hands back, in `next`, `dryRun`, a hint or `ctx.commandLine`, is quoted for POSIX sh: it runs as printed in sh, bash, zsh and Git Bash, and not in PowerShell, where `'\''` is no escape, nor in cmd.exe, where single quotes do not quote. An agent on Windows given another shell runs the line from sh, or passes the values with `--input @file.json`.

agentcli renders for no other shell, because a CLI cannot know which shell its caller will paste the line into: its parent is usually the agent's harness, and `PSModulePath` is set on every Windows machine, Git Bash included. And cmd.exe has no quoting that carries every word back unchanged, since `%`, `!` and `^` mean different things depending on delayed expansion, so the Contract's promise that a Command Line parses back to its input could not hold there.

## Considered Options

- Rendering for the caller's shell, with a round-trip check per dialect: rejected for the reasons above.
- Handing back `argv`, the words before quoting, beside each `command`: left out until a caller needs it, since it widens every Framework Line and `ctx.commandLine` while agents type calls into a shell.
