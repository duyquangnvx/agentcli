# 01: `checkConformance` spawns the binary and checks its output

Status: ready-for-agent

**What to build:** The `agentcli/testkit` subpath with `checkConformance({ command, env?, cwd? })`. It spawns the binary under a temporary `HOME` and `XDG_CONFIG_HOME`, reads the root `--schema`, runs each example by effect, and reports `stdout-json`, `error-line` and `undeclared-code`. The Biome import boundary, the `exports` entry, `test:pack`, and a test running it on the example CLI as part of `pnpm check`. See `../spec.md`.

**Blocked by:** None

- [ ] On the example CLI, `checkConformance` returns no failures
- [ ] A fake binary that prints two JSON values, or a log line on stdout, fails `stdout-json` naming the argv
- [ ] A fake binary that fails with text on stdout, no Error Line last on stderr, or an exit code other than its code's Exit Class fails `error-line`
- [ ] A fake binary failing with a code missing from `--schema` fails `undeclared-code`
- [ ] `write` examples run only with `--dry-run`; a fake binary records it was never called without it
- [ ] An env file under the real `~/.config/<cli>/` is never read during a run
- [ ] Biome fails an import of `./testkit/` from the rest of `src/`
- [ ] `test:pack` imports `agentcli/testkit`
- [ ] An `### Added` line in CHANGELOG
