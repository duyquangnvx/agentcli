# 04: --input, --fields, env and env file

Status: ready-for-agent

Blocked by: 03

**What to build:** `input.ts` (`--input @file|-`, flags winning), `fields.ts`, `env.ts` with the env file under `configDir`, `configDir` exported. See ADR 0003, ADR 0005 and `../spec.md` (Package metadata).

- [ ] Behaviours: Input; --fields; Env and env file; createCli env issues
- [ ] Hints and help never show `--input '<json>'`; the parser still takes inline JSON
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
