# Completion: the finished agentcli

The end state agentcli is built toward, from the [2026-11-16 architecture & roadmap draft](draft-2026-11-16.md), read as a delta on the shipped v0.1.3. Sprints are build order by dependency, not releases. Each sprint becomes `.scratch/<feature>/spec.md` with tickets once grilled. Where the sprints land in the code: [the kernel spec](../kernel/spec.md).

## Notes

- Claude Code facts checked against the official docs on 2026-11-17 (`code.claude.com/docs/en/tools-reference.md`, CHANGELOG): a success over ~30,000 chars is saved to a file with a 2,000-char preview; a failure gets a ~10,000-char head-and-tail excerpt; a foreground command past its 120 s timeout moves to the background (since 2.0.19); a stopped command gets SIGTERM. Not in official docs: a 2,000-char line cap in Read, whether Bash captures stderr, which exit code a pipeline reports.
- Reproduced 2026-11-17: `todo list --limit 20000 | head -c 10` crashes with an unhandled `write EPIPE` stack, exit 1.
- Under `2>&1`, the `{"next":…}` line lands before the data, so `head -c` keeps it but `2>&1 | jq` fails.
- Stderr probe, 2026-11-20, Claude Code 2.1.329 with `claude-opus-5-5` ([report](../../packages/eval/results/2026-11-20-probe.md)), the same facts as 2026-11-17 on 2.1.326: a Bash tool result shows stdout and stderr merged in one text, interleaved in time order, as under `2>&1`, so every bare call sees what [output-under-pipes](../output-under-pipes/spec.md) designs for `2>&1`. Bare, stderr and the exit code reach the agent (`Exit code 3` heads the result, `is_error: true`). Piped into `head`, stderr still reaches it but the exit code is the pipeline's, 0. ADR 0006 stands.
- Output variants, 2026-11-20: silent logs off a TTY, and pretty-printed or NDJSON list results, beat today's output on no task ([verdict](../output-under-pipes/spec.md#verdict-2026-11-20)); logs stay on stderr and a list stays one-line JSON.

## Decisions so far

- The draft's incur-vs-own-kernel gate is dropped: agentcli is option B, existing names kept (`createCli`, `--input`, `plan`/`apply`).
- 2026-11-18: the kernel is rewritten from scratch on `kernel-rewrite`, straight to the end state of Sprints 1b, 4 (decided half), 5, 6 and 7 ([kernel](../kernel/spec.md)). It is one package in a pnpm workspace; setup, testkit and auth become sibling packages under one version ([ADR 0015](../../docs/adr/0015-the-kernel-is-one-package.md)). The kernel never names Skills; a Skill is how an agent finds the CLI (ADR 0014, amended).
- Eval gates apply only to scaffolding (parts meant to stay thin and removable): such a part stays only if the eval shows it helps.
- The Skill is not scaffolding: a globally installed CLI is invisible to an agent without one, as Claude in Chrome ships a skill although it is built in. The eval measures whether the Skill triggers and what its body adds, never whether to keep it.
- ADR 0006 stands: stdout holds only data, errors are the last stderr line. The draft's `data`/`meta` envelope is dropped.
- Target (GLOSSARY) replaces `--yes` with `--confirm <value>`; a Target field has no default and is never read from the env file.
- `--fields` stays: ~60 lines, cheap to keep.
- A value commands share is a Resource (GLOSSARY), declared per command (`defineResource({ env?, errors?, uses?, create, dispose? })`, `uses`), not one `createCli({ context })` factory: its env and errors join only the commands that use it (ADR 0003, ADR 0011), `dispose` always runs, tests replace it. It reaches the command as a field of its Context. Cross-cutting work (telemetry, audit) is middleware, still out.
- Long jobs: Claude Code backgrounds a run past its timeout and reports when it ends, so a job command waits until done by default, up to 600 s (Claude Code ends an unattended background command after 10 minutes in `-p`); `--wait` only lowers it, and the framework drives the polling (ADR 0012).
- Audience: a personal project, published to npmjs. Docs are written for the author's own agents; no contributor guide.
- Zod 4 stays the only schema library, with no schema interface in between: one adapter makes a hypothetical seam.
- Layout: see [the kernel spec](../kernel/spec.md) (Layout); the config folder is the kernel's public `configDir`.
- Version 1.0: semver covers the TypeScript API, the `zod` peer range and `docs/contract.md`, which ships in the package; no `deprecated` fields; the two real CLIs are ztask-cli and any CLI that signs in with a real OAuth provider.
- Against the [agent-friendly CLI research](../../../../../home/docs/research/agent-friendly-cli-design.md): the default job wait stays 600 s, fitted to Claude Code's move to the background (ADR 0012); an agent on a harness without one passes `--wait`, as the long-jobs how-to says. A CLI ships one Skill unless its jobs are genuinely separate.
- Skills install with agentcli's own `setup`, not Vercel's `skills` CLI, in the same `~/.agents/skills` layout; a CLI keeps its Skills under `skills/<name>` so `skills experimental_sync` serves a project dependency ([ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md)).
- First real CLI: the ztask-cli branch that replaces agent-cli with agentcli. It gates 1.0, can carry the eval's wrong-Target task, and may supply a real OAuth provider.
- 2026-11-19: docs-lint (`checkDocs`) is dropped. Docs and Skills ship as files; checking the command lines in them against the Command Tree is more machinery than the drift it would catch.
- Out: `ctx.prompt()`, TOON or any token-compressed format, input hardening against invented values (control or invisible characters, path traversal: scaffolding, only once the eval or a real incident shows it helps), MCP, shell completions, commands generated from OpenAPI, Bun/Deno, single binary, `docs`/`skill show` commands, coloured tables on a TTY.

## Sprints

Build order after the kernel rewrite. The sprint specs below remain the decisions; the kernel spec builds the ones marked kernel.

| # | Sprint | Spec | Depends on |
| --- | --- | --- | --- |
| K | Kernel rewrite (Sprints 1b, 4 decided half, 5, 6, 7) | [kernel](../kernel/spec.md), ADR 0015 | — |
| S | Setup package: Skills sync, `SKILL_CONFLICT`, Skill checks, stale-Skills notice | [skills](../skills/spec.md), [setup](../setup/spec.md), ADR 0014 | K |
| T | Testkit package: conformance | [testkit](../testkit/spec.md) | K, S |
| E | Eval, then the output-under-pipes variants | [eval package](../eval-package/spec.md) (building [eval](../eval/spec.md)), [output-under-pipes](../output-under-pipes/spec.md) | S |
| A | Auth package | [auth package](../auth-package/spec.md), porting [sign-in](../sign-in/spec.md), ADR 0013 | K |
| 1.0 | Version 1.0 | [v1](../v1/spec.md) | all |

## Fog

- `doctor`: whether a CLI needs one once setup and auth exist ([kernel](../kernel/spec.md), Fog).

- Sprint 8: no real OAuth provider tried yet; the design follows the RFCs, and the how-to says so. The check against ztask's sign-in ([sign-in issue 06](../sign-in/issues/06-check-a-real-provider.md)) gates 1.0.
- After the last sprint: review every decision and spec for a design narrowed to one case where the need is general (as the app context first was to `{ api }`).
