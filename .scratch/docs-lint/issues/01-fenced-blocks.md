# 01: `checkDocs` over fenced code blocks

Status: wontfix

Dropped with [docs-lint](../spec.md).

**What to build:** `checkDocs({ cli, files? })` in `agentcli/testkit`, in `src/testkit/docs.ts`, reading the declared Skills and docs and finding command lines in fenced blocks (no language, `sh`, `bash`, `zsh`, `console`, `shell`, `shell-session`; optional `$ `), failing unknown commands and flags, wrong enum values or types, and extra positionals through the real parser as `doc-command` failures with `file` and `line`. See `../spec.md`.

**Blocked by:** testkit 01, skills 01

- [ ] A doc with `todo lst` returns one `doc-command` failure naming the file and line
- [ ] `todo add x --priorty high` and `todo add x --priority urgent` fail; `todo add` with no title passes
- [ ] `todo done <id>` and `todo <command> --help` pass
- [ ] A line in a `ts` block that starts with `todo` is ignored
- [ ] Biome allows `src/testkit/docs.ts`, and no other testkit file, to import `command-line.ts`
- [ ] An `### Added` line in CHANGELOG
