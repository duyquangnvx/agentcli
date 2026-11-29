---
status: accepted, amended by ADR 0031
---

# Declared variables also come from an env file, under the environment

Amended by [ADR 0031](0031-the-env-file-token-follows-its-server.md): a token `auth` reads only from the env file is ignored when the environment picks another server.

`main()` also reads a command's declared variables from `$XDG_CONFIG_HOME/<cli>/.env`, else `~/.config/<cli>/.env`, and a value set in the process environment wins over the file. An agent's shell rarely carries the operator's long-lived tokens, and an operator who writes them once to a file the CLI owns should not have to export them into every session. Only a command that declares `env` reads the file, so an unreadable file blocks nothing else, and `run()` reads it only when a test passes its path.

## Considered Options

- A file the CLI's caller names with a flag: rejected, the agent would have to know and repeat the path on every call.
- A project-level `.env` in the working directory: rejected, it changes what a command does depending on where the agent runs it, and a token checked into a repo leaks.
- The same fallback for flags: rejected, flags are the call itself, and a hidden default from a file makes one command line behave differently per machine.
