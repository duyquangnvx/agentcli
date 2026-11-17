# Docs lint

Status: ready-for-agent

## Why

A skill and how-tos are written by hand, so they drift from the commands: a renamed flag stays in the skill, and the agent that follows it gets `UNKNOWN_FLAG`. Parsing every command written in them against the real command tree catches the drift in the author's tests. Sprint 2 of [the completion map](../completion/map.md).

## Decisions

### Interface

- `agentcli/testkit` exports `checkDocs(cli, also?): Promise<Failure[]>`. It reads the Skills and docs the CLI declares on `createCli` ([skills](../skills/spec.md)); `also` adds globs such as `README.md`. `Failure` is the testkit's. An author asserts `toEqual([])` in a test.
- It runs in process with the parser the binary uses (`command-line.ts`), so it works only for a CLI built on agentcli. A second parser built from JSON Schema would drift from the first.
- `createCli` never reads docs: reading files on every run is slow and can fail on an installed CLI.

### What is a command line

- A line in a fenced code block with no language or `sh`, `bash`, `console` or `shell`, starting with the CLI's name, after an optional `$ `.
- An inline code span starting with the CLI's name, such as `` `todo list --all` ``.
- A call through `npx … <name>` counts, after the prefix is dropped.

### What fails

- An unknown command, an unknown flag, a value outside an enum or of the wrong type, an extra positional.
- A missing required field does not: prose shows partial calls such as `todo add` and explains the rest.
- A placeholder such as `<title>` or `<id>` passes wherever a value goes.
- A relative link to a file that does not exist, including `docs/...` from a `SKILL.md`, resolved as it will be once installed.

### Applied to agentcli itself

`pnpm check` runs `checkDocs` with the example CLI, its declared Skill and docs, plus `README.md` and `docs/how-to/*.md`.

## Out of scope

- Checking that a documented call would succeed.
- Commands of other CLIs mentioned in the same docs.
