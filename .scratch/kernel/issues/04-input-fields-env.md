# 04: --input, --fields, env and env file

Status: ready-for-agent

Blocked by: 03

**What to build:** `input.ts` (`--input @file|-`, flags winning), `fields.ts`, `env.ts` with the env file under `configDir`, `configDir` exported. See ADR 0003, ADR 0005 and `../spec.md` (Package metadata).

- [x] Behaviours: Input; --fields; Env and env file; createCli env issues (except the lines below)
- [x] Hints and help never show `--input '<json>'`; the parser still takes inline JSON
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
- [x] Deferred from 02 and 03: `INVALID_INPUT` with `details.issues` and defaults applied; command help's `--input` and `--fields` lines and root help's `--fields` line; `--help`, `--schema`, `--version` with an empty environment and an unreadable env file; the Environment sections of command and root help and `env` in `--schema`; `ENV_FILE_UNREADABLE` in root `--schema`
- [x] `examples/todo` declares `TODO_FILE` as `env` instead of reading `process.env`

Lines of these groups left to later slices, because what they observe arrives there:

- 05: `--fields` projecting each item of a page and kept in `next.command`.
- 06: `--fields` not checked in a dry run (help already says so); `--dry-run` on a read command failing before input, from "Order of checks".
- 07: missing `--confirm` before input and the `--confirm` match before the environment, from "Order of checks".
- 08: `--fields photo.name` projecting a nested field of an opened file.
- 09: Resources' env joined into a command's (`CompiledEnv.schemas` gains each used Resource's schema), variables compared by JSON Schema rather than description, and `resume`'s env for a write job in 10.

`cli.run` reads an env file only when given `envFile` (ADR 0005), so the `$XDG_CONFIG_HOME/<name>/.env` path is tested through `main` with `XDG_CONFIG_HOME` stubbed, and `configDir` directly. A `MISSING_ENV` lists only the missing variables when some are also invalid, as in v0.1.3; `details` holds both lists.
