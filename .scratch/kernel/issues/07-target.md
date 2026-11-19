# 07: destructive commands and Target

Status: ready-for-agent

Blocked by: 06

**What to build:** `target` on `defineCommand`, `--confirm` added to `destructive` input through `compile`, gates 1 and 3, `CONFIRMATION_REQUIRED`/`CONFIRMATION_MISMATCH`, `--confirm` only in the `dryRun` line, `run` hints rendering a destructive call with `--dry-run`. See target spec and ADR 0010.

- [x] Behaviours: the Target lines of Write commands and dry run
- [x] `examples/todo remove` declares `target: "id"`
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
- [x] Deferred from 03, 04 and 06: "(destructive)" in root help; a destructive command's examples with `--dry-run` in help and as authored in `--schema`; `--yes`, `--force`, `-f` hinting `--confirm`; `ctx.fail`'s `run` rendering `--dry-run` for a destructive command; missing `--confirm` before input and the match before the environment; `--confirm <Target>` in `dryRun.command`; the how-tos', README's and the example Skill's `--yes`

`effect: "destructive"` compiles to `Shape` `write` with `effect` and `target` beside it, and its Compiled input gains `confirm`, the Target's own schema made optional, as a framework-owned field: the parser, help and `--schema` read it from there, and `--confirm` is `UNKNOWN_FLAG` on every other command. `invoke` fails a missing `--confirm` before input unless the call is a dry run, strips `confirm` before the input schema and `plan`, then parses it through the Target's schema and compares it deep-equal with the parsed Target before the environment. The Command Line module's `render` drops `confirm`, so every example, hint and `next` lacks it; `confirmedLine` renders it for the `dryRun` line only, and the shared round trip checks the call with it. `offeredLine` adds `--dry-run` to a destructive call in help examples and `ctx.fail` hints. The author-API changes are in the spec's Author API.

Lines left to later slices, because what they observe arrives there:

- testkit package: `destructive-guard` (target spec, Testkit): done in [testkit-package 04](../../testkit-package/issues/04-list-and-destructive.md).
- eval: the task that removes one todo among similar ones (target spec, Example and docs).
