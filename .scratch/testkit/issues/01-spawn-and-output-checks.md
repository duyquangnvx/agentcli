# 01: `checkConformance` spawns the binary and checks its output

Status: ready-for-agent

**What to build:** The `agentcli/testkit` subpath with `checkConformance({ command, env?, cwd? })` returning `{ ran, failures }`. It spawns the binary with a minimal environment in a temporary folder, reads the root `--schema` (each example now carries its `argv`), runs each example by effect, and reports `stdout-json`, `error-line` and `no-ansi`. The Biome import boundary, the `exports` entry, `test:pack`, and a test running it on the example CLI as part of `pnpm check`. See `../spec.md`.

**Blocked by:** None

- [ ] On the example CLI, `checkConformance` returns no failures, and `ran` lists `stdout-json`, `error-line` and `no-ansi`
- [ ] `todo --schema` lists each example as `{ line, argv }`; its `argv`, run after the CLI name, makes the same call as its `line`
- [ ] A fake binary that prints two JSON values, or a log line on stdout, fails `stdout-json` naming the argv
- [ ] A fake binary that fails with text on stdout, no Error Line last on stderr, or an exit code other than its code's Exit Class fails `error-line`
- [ ] A fake binary that prints an ANSI escape when piped fails `no-ansi`
- [ ] `write` examples run only with `--dry-run`; a fake binary records it was never called without it
- [ ] A variable exported in the parent process, and an env file under the real `~/.config/<cli>/`, never reach a run
- [ ] Each example is spawned once, and its one call is judged by `stdout-json`, `error-line` and `no-ansi`
- [ ] With no `cwd`, a fake binary records the temporary folder as its working directory
- [ ] A fake binary that never exits is killed after `CALL_DEADLINE_MS` and fails `deadline`, and no other check reports that call
- [ ] Biome fails an import of `./testkit/` from the rest of `src/`, and an import of `src/command-line.ts` from `src/testkit/` outside `docs.ts`
- [ ] `test:pack` imports `agentcli/testkit`
- [ ] An `### Added` line in CHANGELOG, and a `### Changed` line for examples in `--schema`
