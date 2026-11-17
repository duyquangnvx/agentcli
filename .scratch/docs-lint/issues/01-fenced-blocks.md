# 01: `checkDocs` over fenced code blocks

Status: ready-for-agent

**What to build:** `checkDocs(cli, also?)` in `agentcli/testkit`, reading the declared Skills and docs and finding command lines in fenced blocks (no language, `sh`, `bash`, `console`, `shell`; optional `$ `) and failing unknown commands and flags, wrong enum values or types, and extra positionals, through the real parser. See `../spec.md`.

**Blocked by:** testkit 01, skills 01

- [ ] A doc with `todo lst` fails, naming the file and line
- [ ] `todo add x --priorty high` and `todo add x --priority urgent` fail; `todo add` with no title passes
- [ ] `todo done <id>` passes
- [ ] A line in a `ts` block that starts with `todo` is ignored
- [ ] An `### Added` line in CHANGELOG
