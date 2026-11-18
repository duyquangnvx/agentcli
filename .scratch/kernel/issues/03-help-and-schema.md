# 03: Help, --schema, --version, usage errors

Status: ready-for-agent

Blocked by: 02

**What to build:** `help.ts` from `Compiled`: root, group and command help, `help <cmd>` alias, `--schema` (examples as `{ line, argv }`), `--version`, unknown command and flag with "did you mean", the usage hint. `--input` described as "from @file or - (stdin)". See `../spec.md` (Framework flags).

- [x] Behaviours: Help and --schema; Command Line lines on unknown flags, commands and synonyms (except the lines below)
- [x] `--help`, `--schema`, `--version` succeed with an empty environment (landed with 04): true today, since nothing reads an environment yet; the test that means something needs a command declaring `env`, so it lands with 04
- [x] `ctx.fail(code, message, { run: { command, input } })`, typed by that command's input and rendered into the hint (calling-conventions); deferred from 02, with the lines 02 lists as left to 03. `--dry-run` for a `destructive` one lands with 07
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change

Help is built so each later flag or section is data on the Compiled command: `globals` (the framework switches a command takes, which `--dry-run` joins in 06), `fields` (which `--limit`/`--cursor`, `--confirm`, `--wait` join as framework-owned input fields), `errors` and `effect`. Synonym hints apply only when the command takes the flag they name, so `--yes` → `--confirm` and `--max` → `--limit` switch on by themselves when 05 and 07 add those flags.

Lines of these groups left to later slices, because what they observe arrives there:

- 04: command help's `--input` ("Whole input as JSON from @file or - (stdin)") and `--fields` lines, root help's `--fields` line ("not checked in a dry run"); `--help`, `--schema`, `--version` with an empty environment; the Environment sections of command and root help and `env` in `--schema`; `ENV_FILE_UNREADABLE` in root `--schema`.
- 05: `--max`, `--per-page`, `--page-size`, `--count`, `-n` hinting `--limit` on a List Command (`list --max 5` → "Did you mean --tag or --limit?"); `list: { limit }` in `--schema`; the `next` sentence of the output contract.
- 06: the `dryRun` sentence of the output contract; `--dry-run` in a write command's "Also:".
- 07: "(destructive)" marks in root help; a destructive command's examples with `--dry-run` in help and as authored in `--schema`; `--yes`, `--force`, `-f` hinting `--confirm`; `ctx.fail`'s `run` rendering `--dry-run` for a `destructive` command.
- 08: `UNAVAILABLE` and `UNSAFE_METHOD_IN_PLAN` in root `--schema`.
- 09: "written before the data" in the output contract, once 09 fixes the Framework Line's order under `2>&1`.
- 11: root help's and root `--schema`'s docs.

`help help add` fails with `Unknown command "todo help".`, not the v0.1.3 `"help"`, since slice 02 names the CLI in every `UNKNOWN_COMMAND` message. `help <path> ...` is exactly `<path> --help ...`: the behaviour line "trailing args after `help add` are ignored" holds only for words the command's grammar takes (`help add false` gives `add`'s help), and an unknown flag or extra argument fails as it would after `--help`. `--schema help add` prints `add --schema`. A "did you mean" hint stays relative to the CLI, as the behaviour line spells it: `Did you mean "list"?`.
