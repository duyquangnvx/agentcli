# 01: Environment schema per command

Status: ready-for-agent

**What to build:** Each command declares `env` as a Zod object; the call checks it before running and `ctx.env` holds only the parsed, declared variables. See docs/adr/0003-env-declared-per-command.md.

**Blocked by:** None

- [x] Missing variables fail with usage error `MISSING_ENV`, invalid ones with `ENV_INVALID`, all reported at once; values never printed
- [x] `""` counts as unset
- [x] Checked after input and before the `--yes`/`--dry-run` gates; `--help`, `--schema`, `--version` never require env
- [x] `createCli` rejects env fields without `.describe()`, names not in UPPER_SNAKE, inputs that cannot accept a string, and one name described differently across commands
- [x] `createCli` rejects input fields named like credentials (not bare `token`)
- [x] Command help, root help and `--schema` show env from the schema; `CliMeta.env` is gone
- [x] The todo example declares `TODO_FILE` on its commands
