# Version 1.0

Status: needs-info

## Why

From 1.0 agentcli is under semver, so CLIs built on it can rely on what it promises their callers, their Operators and their authors. Phase 4 of the [2026-11-16 draft](../completion/draft-2026-11-16.md). Sprint 9 of [the completion map](../completion/map.md).

## Decisions

### What semver covers

- The TypeScript authoring API: every export of `.`, `./setup`, `./testkit` and `./auth` (`createCli`, `defineCommand`, `defineResource`, `globalSetup`, `setupLineOf`, `checkConformance`, `checkDocs` and the `Failure.check` ids, `oauth`).
- The peer `zod` range.
- `docs/contract.md`, the runtime contract.
- Removing or changing a promise is major; an addition, such as a new framework Error Code, `--schema` field or global flag, is minor; a wording-only edit is patch.
- AGENTS.md's "Project status" changes with the release: breaking changes are no longer welcome.

### `docs/contract.md`

Each rule links its ADR and names the testkit check that shows it, or the type or ADR that guarantees it where a spawned binary cannot show it. It ships in the tarball, and `test:pack` asserts it is there. It tells CLI authors that an agentcli major changing it is a major for their CLI too, since their callers see the change.

Caller-facing:

- stdout holds only data; the Framework Line (`error`, `next` or `dryRun`) is the last line of stderr and is written before the data ([ADR 0006](../../docs/adr/0006-stdout-only-data.md), [output-under-pipes](../output-under-pipes/spec.md)).
- The Error Line, the Exit Classes, and Error Codes as stable names, the framework's included: `FRAMEWORK_ERRORS` (`INTERNAL`, `OUTPUT_INVALID`, `UNSAFE_METHOD_IN_PLAN`, `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `UNKNOWN_FIELD`, `MISSING_VALUE`, `UNEXPECTED_ARGUMENT`, `INVALID_INPUT`, `INVALID_JSON`, `STDIN_IS_TTY`, `DRY_RUN_UNSUPPORTED`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_MISMATCH`, `MISSING_ENV`, `ENV_INVALID`, `ENV_FILE_UNREADABLE`, `FILE_NOT_FOUND`, `NOT_A_FILE`, `FILE_ACCESS_DENIED`, `UNAVAILABLE`, `UNANSWERED`), `SETUP_ERRORS` (`NOT_GLOBAL_INSTALL`, `NPM_FAILED`, `PACKAGE_NOT_FOUND`, `SKILL_MISSING`, `SKILL_CONFLICT`, `WRITE_DENIED`) the `auth` Resource's (`AUTH_REQUIRED`, `TOKEN_REJECTED`, `TOKEN_STORE_UNREADABLE`, `AUTH_PROVIDER_INVALID`) and `login`'s `LOGIN_DENIED` ([ADR 0004](../../docs/adr/0004-the-rerun-is-the-retry.md)).
- An unknown command or flag is a usage error, never auto-corrected.
- The Command Line grammar: comma-split array flags ([ADR 0008](../../docs/adr/0008-commas-split-array-flags.md)), a switch never takes the next argument, `--input @file|-`, `--limit` and `--cursor`, `--dry-run`, `--confirm`, `--wait`, `--json`, `--fields`, `--help`, `--schema`.
- The `--schema` shape: `effect`, `target`, `errors`, `examples` (each its line and `argv`), `list: { limit }`, `job`, `docs`, `skills`.
- `next` is `{ command, cursor? }`, rendered by the framework, and may name the same call with unchanged input ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)).
- Every dry run ends with one `{"dryRun":{"command":…}}` line: the same call without `--dry-run` and with no `--json`, with `--confirm` for a `destructive` command ([ADR 0001](../../docs/adr/0001-dry-run-via-plan-apply.md), [ADR 0010](../../docs/adr/0010-confirm-names-the-target.md)).
- A Target never comes from a default, a config file or the env file; a `destructive` call restates it in `--confirm` ([ADR 0010](../../docs/adr/0010-confirm-names-the-target.md)).
- A job waits until done or the wait ends: `MAX_WAIT_S` = `DEFAULT_WAIT_S` = 600, `--wait` only lowers it, and a wait that runs out, or SIGTERM while polling, returns the latest status as data with `next` and exit 0 ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)).
- A call cancelled by SIGINT or SIGTERM that ends within the grace returns its own outcome and Error Line; past the grace it exits 130 or 143 with no Error Line ([resources](../resources/spec.md)).
- No prompts; a write to a closed stdout or stderr is dropped silently, and the call exits with its own code ([testkit](../testkit/spec.md)).
- The data of the library commands: `setup` and `update` ([setup](../setup/spec.md), [skills](../skills/spec.md)), `login`'s `pending | signed-in` union, whose `pending` carries `next`, and `status`'s `signedIn` union ([sign-in](../sign-in/spec.md)).

Operator-facing:

- The env file's location and precedence ([ADR 0005](../../docs/adr/0005-env-file-under-the-environment.md)).
- The token variable overrides stored tokens ([ADR 0013](../../docs/adr/0013-sign-in-tokens-behind-a-resource.md)).
- The on-disk layout: the config folder `$XDG_CONFIG_HOME/<cli>` (else `~/.config/<cli>`) holding the env file, `skills.json`, and an `auth/` folder (0700) with `tokens.json`, `device.json` and its lock; Skills in `~/.agents/skills/<name>` with a link in each harness folder ([ADR 0009](../../docs/adr/0009-setup-installs-with-the-npm-beside-node.md), [ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md)).

### Before the release

- ADRs 0010–0014 are each accepted or superseded.

## Gate

- Two real CLIs on agentcli pass the testkit and the eval: the ztask-cli branch that replaces agent-cli with agentcli, and `gh-agent` (`examples/github`), which signs in to GitHub with `@duyquangnvx/agentcli-auth` ([sign-in issue 06](../sign-in/issues/06-check-a-real-provider.md#answer)).
- Passing the eval means each of the CLI's own tasks completes in at least 4 of 5 runs.
- The testkit runs `setup --dry-run`, whose plan asks the registry, so the gate needs network access.

## Out of scope

- `deprecated` fields: an alias mechanism comes when a real CLI renames a flag.
