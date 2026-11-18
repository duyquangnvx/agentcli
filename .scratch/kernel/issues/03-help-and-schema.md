# 03: Help, --schema, --version, usage errors

Status: ready-for-agent

Blocked by: 02

**What to build:** `help.ts` from `Compiled`: root, group and command help, `help <cmd>` alias, `--schema` (examples as `{ line, argv }`), `--version`, unknown command and flag with "did you mean", the usage hint. `--input` described as "from @file or - (stdin)". See `../spec.md` (Framework flags).

- [ ] Behaviours: Help and --schema; Command Line lines on unknown flags, commands and synonyms
- [ ] `--help`, `--schema`, `--version` succeed with an empty environment
- [ ] `ctx.fail(code, message, { run: { command, input } })`, typed by that command's input and rendered into the hint, `--dry-run` for a `destructive` one (calling-conventions); deferred from 02, with the lines 02 lists as left to 03
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
