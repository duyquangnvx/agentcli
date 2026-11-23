# Docs lint

Status: wontfix

Dropped 2026-11-19: a CLI's docs and Skills are shipped as files, not checked against its commands; parsing every documented command line costs more than the drift it catches. See the [completion map](../completion/map.md).

## Why

Skills and how-tos are written by hand, so they drift from the commands: a renamed flag stays in the Skill, and the agent that follows it gets `UNKNOWN_FLAG`. Parsing every command written in them against the real Command Tree catches the drift in the author's tests. Sprint 2 of [the completion map](../completion/map.md).

## Decisions

### Interface

- `agentcli/testkit` exports `checkDocs({ cli, files? }): Promise<{ failures: Failure[] }>`. It reads the Skills and docs the CLI declares ([skills](../skills/spec.md)); `files` adds paths such as `README.md`, globbed by the caller. An author asserts `toEqual([])` on `failures`.
- `Failure` is the testkit's; this sprint turns it into a tagged union on `check`. `checkDocs` adds `doc-command`, `doc-link` and `doc-skill`, each with `file` and `line`.
- `src/testkit/docs.ts` alone in the testkit may import internal `command-line.ts`, and what it needs to read a Cli's definition (declared Skills, docs, `packageDir`), so it parses with the parser the binary uses and works only for a CLI built on agentcli. A second parser built from JSON Schema would drift from the first. The rest of the testkit stays black-box, importing only the public entry, `zod` and `node:*` ([testkit](../testkit/spec.md)).
- `createCli` never parses doc contents; command lines are checked in the author's tests.

### What is a command line

- A line in a fenced code block with no language or `sh`, `bash`, `zsh`, `console`, `shell` or `shell-session`, starting with the CLI's name, after an optional `$ `.
- An inline code span starting with the CLI's name, such as `` `todo list --all` ``.
- A call through `npx … <package>`, matched by the package name from `packageDir`'s `package.json` with any `@version` dropped and npx's own options skipped, counts as the CLI's name.
- The line is split into words as a shell quotes them:
  - `\` continuations are joined;
  - leading `VAR=value` words are dropped;
  - the line ends at the first unquoted `|`, `||`, `&&`, `;`, `>`, `2>&1` or `#`, so `todo list | jq '.[0].id'` checks `todo list`;
  - a word holding `$` (`$ID`, `"$(…)"`) is a placeholder.
- What remains after the CLI's name is the Command Line.

### What fails

- An unknown command, an unknown flag, a value outside an enum or of the wrong type, an extra positional.
- A missing required field does not: prose shows partial calls such as `todo add` and explains the rest.
- A placeholder such as `<title>` or `<id>` passes wherever a value or a command goes.
- A documented `--input` with inline JSON, as [calling conventions](../calling-conventions/spec.md) rules.
- A relative link to a file that does not exist, including `docs/...` from a `SKILL.md`, resolved as it will be once installed. URLs and `#anchors` are not checked.
- A `SKILL.md` whose frontmatter `name` differs from its folder's name or is not 1–64 lowercase letters, digits and single hyphens, or whose `description` is missing or over 1,024 characters: the limits of the [Agent Skills spec](https://agentskills.io/specification). The `description` is all a harness keeps in context to choose the Skill, so it stays short.

### Applied to agentcli itself

A vitest test runs `checkDocs` with the example CLI, its declared Skill and docs, plus `README.md` and `docs/how-to/*.md`, and over a fixture doc holding each failing case, so the pre-commit hook runs it.

## Out of scope

- Checking that a documented call would succeed.
- Commands of other CLIs mentioned in the same docs.
