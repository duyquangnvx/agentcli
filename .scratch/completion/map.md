# Completion: the finished agentcli

The end state agentcli is built toward, from the [2026-11-16 architecture & roadmap draft](draft-2026-11-16.md), read as a delta on the shipped v0.1.3. Sprints are build order by dependency, not releases. Each sprint becomes `.scratch/<feature>/spec.md` with tickets once grilled.

## Notes

- Claude Code facts checked against the official docs on 2026-11-17 (`code.claude.com/docs/en/tools-reference.md`, CHANGELOG): a success over ~30,000 chars is saved to a file with a 2,000-char preview; a failure gets a ~10,000-char head-and-tail excerpt; a foreground command past its 120 s timeout moves to the background (since 2.0.19); a stopped command gets SIGTERM. Not in official docs: a 2,000-char line cap in Read, whether Bash captures stderr, which exit code a pipeline reports.
- Reproduced 2026-11-17: `todo list --limit 20000 | head -c 10` crashes with an unhandled `write EPIPE` stack, exit 1.
- Under `2>&1`, the `{"next":…}` line lands before the data, so `head -c` keeps it but `2>&1 | jq` fails.

## Decisions so far

- The draft's incur-vs-own-kernel gate is dropped: agentcli is option B. One package with subpaths, existing names kept (`createCli`, `--input`, `plan`/`apply`).
- Eval gates apply only to scaffolding (parts meant to stay thin and removable): such a part stays only if the eval shows it helps.
- The Skill is not scaffolding: a globally installed CLI is invisible to an agent without one, as Claude in Chrome ships a skill although it is built in. The eval measures whether the Skill triggers and what its body adds, never whether to keep it.
- ADR 0006 stands: stdout holds only data, errors are the last stderr line. The draft's `data`/`meta` envelope is dropped.
- Target (GLOSSARY) replaces `--yes` with `--confirm <value>`; a Target field has no default and is never read from the env file.
- `--fields` stays: ~60 lines, cheap to keep.
- A value commands share is a Resource (GLOSSARY), declared per command (`defineResource({ env?, errors?, uses?, create, dispose? })`, `uses`), not one `createCli({ context })` factory: its env and errors join only the commands that use it (ADR 0003, ADR 0011), `dispose` always runs, tests replace it. It reaches the command as a field of its Context. Cross-cutting work (telemetry, audit) is middleware, still out.
- In: black-box testkit (`agentcli/testkit`), eval in the repo (not shipped), EPIPE fix, Resources declared per command (not a `createCli` factory, ADR 0011), `signal`, long-job helper, device flow, lint of commands written in skill and docs.
- Sprint 1 grilled into [testkit](../testkit/spec.md); Sprint 2 into [docs-lint](../docs-lint/spec.md); Sprint 2b into [skills](../skills/spec.md) with ADR 0014; Sprint 3 into [eval](../eval/spec.md); Sprint 4 partly into [output-under-pipes](../output-under-pipes/spec.md), the rest waits on eval; Sprint 5 into [target](../target/spec.md) with ADR 0010; Sprint 6 into [resources](../resources/spec.md) with ADR 0011; Sprint 7 into [long-jobs](../long-jobs/spec.md) with ADR 0012; Sprint 8 into [sign-in](../sign-in/spec.md) with ADR 0013; Sprint 1b into [calling-conventions](../calling-conventions/spec.md); Sprint 9 into [v1](../v1/spec.md). Order of sprints as below.
- Long jobs: Claude Code backgrounds a run past its timeout and reports when it ends, so a job command waits until done by default, up to 600 s (Claude Code ends an unattended background command after 10 minutes in `-p`); `--wait` only lowers it, and the framework drives the polling (ADR 0012).
- Audience: a personal project, published to npmjs. Docs are written for the author's own agents; no contributor guide.
- Zod 4 stays the only schema library, with no schema interface in between: one adapter makes a hypothetical seam.
- Layout: one package, core flat in `src/`, one folder per subpath (`src/setup/`, `src/testkit/`, `src/auth/`); the config folder lives in an internal `src/home.ts`; only `src/testkit/docs.ts` may import the parser. A cleanup commit before Sprint 1 dissolves `src/util.ts` and breaks the `invoke.ts`/`output.ts` type cycle.
- Version 1.0: semver covers the TypeScript API, the `zod` peer range and `docs/contract.md`, which ships in the package; no `deprecated` fields; the two real CLIs are ztask-cli and any CLI that signs in with a real OAuth provider.
- Checked against the [agent-friendly CLI research](../../../../../home/docs/research/agent-friendly-cli-design.md) on 2026-11-17: the default job wait stays 600 s against its advice to end every wait under ~2 minutes (ADR 0012), and a CLI ships one Skill unless its jobs are genuinely separate.
- Settled in the 2026-11-17 review of every sprint spec: the ADR amendments to 0001, 0006, 0010–0014.
- First real CLI: the ztask-cli branch that replaces agent-cli with agentcli. It gates 1.0, can carry the eval's wrong-Target task, and may supply a real OAuth provider.
- Out: `ctx.prompt()`, TOON or any token-compressed format, input hardening against invented values (control or invisible characters, path traversal: scaffolding, only once the eval or a real incident shows it helps), MCP, shell completions, commands generated from OpenAPI, Bun/Deno, single binary, `docs`/`skill show` commands, coloured tables on a TTY.

## Sprints

| # | Sprint | Features | Depends on |
| --- | --- | --- | --- |
| 1 | Conformance testkit | `agentcli/testkit` run against a spawned binary; EPIPE fix as its first failing check | — |
| 2b | Skills and docs | `skills` and `docs` declared in `package.json`, every Skill installed and recorded, `update` removing dropped ones, `SKILL_CONFLICT`, `docs` linked into each Skill | — |
| 2 | Docs lint | Commands in skill and docs code blocks parsed against the command tree | 1, 2b |
| 1b | Calling conventions | `ctx.fail` with exit codes from the declaration, `UsageError` dropped; no inline JSON in help or docs | 1, 2 |
| 3 | Eval | `eval/` harness with a real agent on fixed todo tasks: completion, calls, tokens | — |
| 4 | Output under pipes | Log silence off a TTY and `--verbose`; `next` stays before data under `2>&1` (ADR 0006); NDJSON for lists or not | 1, 3 |
| 5 | Target | One Target field per command, `--confirm <value>` replacing `--yes`, every dry run handing back the call to run, `output` required on writes | 1, 3 |
| 6 | Resources and cancellation | `defineResource` and `uses`, read-only clients during `plan`, `signal` wired into `ctx.fetch` | 1b |
| 7 | Long jobs | Wait until done by default, `--wait <s>` lowers it, `next` to the status command, the framework polls | 6 |
| 8 | Sign-in | `agentcli/auth`: two-call device flow, tokens in a locked file behind the `auth` Resource, no runtime dependency; a spike against a real provider first | 6, 7 |
| 9 | Version 1.0 | `docs/contract.md`, semver on the contract, two real CLIs through testkit and eval | all |

## Fog

- Sprint 4: which log and list-format variants win, once the eval runs.
- Sprint 8: no real OAuth provider tried yet; its spike ticket, against ztask, comes first. Facebook Login for Devices departs from RFC 8628 (its own polling endpoint, `app_id|client_token`, `error_subcode` answers), so the planned Facebook Page CLI needs an adapter, decided once it is built.
- After the last sprint: review every decision and spec for a design narrowed to one case where the need is general (as the app context first was to `{ api }`).
