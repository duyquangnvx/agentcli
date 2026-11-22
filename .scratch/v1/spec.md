# Version 1.0

Status: needs-info

## Why

From 1.0 agentcli is under semver, so CLIs built on it can rely on what it promises their callers, their Operators and their authors. Phase 4 of the [2026-11-16 draft](../completion/draft-2026-11-16.md). Sprint 9 of [the completion map](../completion/map.md).

## Decisions

### What semver covers

- The TypeScript authoring API: every export of the kernel `@duyquangnvx/agentcli` (`createCli`, `defineCommand`, `defineResource`) and of its three sibling packages, `@duyquangnvx/agentcli-setup` (`globalSetup`, `setupLineOf`), `@duyquangnvx/agentcli-testkit` (`checkConformance` and the `Failure.check` ids) and `@duyquangnvx/agentcli-auth` (`oauth`). `checkDocs` was dropped on 2026-11-19 ([the completion map](../completion/map.md)).
- The peer `zod` range.
- `docs/contract.md`, the runtime contract.
- Removing or changing a promise is major; an addition, such as a new framework Error Code, `--schema` field or global flag, is minor; a wording-only edit is patch.
- AGENTS.md's "Project status" changes with the release: breaking changes are no longer welcome.

### `docs/contract.md`

Each rule links its ADR and names the testkit check that shows it, or the type or ADR that guarantees it where a spawned binary cannot show it. It ships in the kernel's tarball, and `test:pack` asserts it is there. Its code table is the list of Error Codes; the kernel's, setup's and auth's `contract.test.ts` compare it with `--schema` both ways. It tells CLI authors that an agentcli major changing it is a major for their CLI too, since their callers see the change.

Caller-facing:

- stdout holds only data; the Framework Line (`error`, `next` or `dryRun`) is the last line of stderr and is written before the data ([ADR 0006](../../docs/adr/0006-stdout-only-data.md), [output-under-pipes](../output-under-pipes/spec.md)).
- The Error Line, the Exit Classes, and Error Codes as stable names, the framework's included ([ADR 0004](../../docs/adr/0004-the-rerun-is-the-retry.md)): the framework's `INTERNAL`, `OUTPUT_INVALID`, `UNSAFE_METHOD_IN_PLAN`, `UNANSWERED`, `CONNECTION_NOT_SECURE`, `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `UNKNOWN_FIELD`, `MISSING_VALUE`, `UNEXPECTED_ARGUMENT`, `INVALID_INPUT`, `INVALID_JSON`, `STDIN_IS_TTY`, `DRY_RUN_UNSUPPORTED`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_MISMATCH`, `MISSING_ENV`, `ENV_INVALID`, `FILE_NOT_FOUND`, `NOT_A_FILE`, `UNAVAILABLE`, `ENV_FILE_UNREADABLE`, `FILE_ACCESS_DENIED`, plus the undeclared `CANCELLED`; `setup`'s and `update`'s `NPM_FAILED`, `PACKAGE_NOT_FOUND`, `SKILL_CONFLICT`, `SKILL_MISSING`, `RECORD_INVALID`, `SKILL_INVALID`, `WRITE_DENIED`, and `update`'s `NOT_GLOBAL_INSTALL`; the `auth` Resource's `AUTH_REQUIRED`, `TOKEN_REJECTED`, `TOKEN_STORE_UNREADABLE`, `TOKEN_STORE_BUSY`, `AUTH_PROVIDER_INVALID`, and `login`'s `LOGIN_DENIED`. `login`, `logout` and `status` each declare their own subset; the contract's table says which.
- An unknown command or flag is a usage error, never auto-corrected.
- The Command Line grammar: comma-split array flags ([ADR 0008](../../docs/adr/0008-commas-split-array-flags.md)), a switch never takes the next argument, `--input @file|-`, `--limit` and `--cursor`, `--dry-run`, `--confirm`, `--wait`, `--json`, `--fields`, `--help`, `--schema`, and `--version` at the root or a group.
- The `--schema` shape: the root's `{ name, version, description?, globalFlags, errors, commands, docs? }`, `docs` being `{ path, files }` when the CLI declares a docs folder; each command's `{ command, description, usage, effect, target?, list?: { limit }, job?: { resume }, positionals?, input, output?, env?, errors?, examples? }`, each example `{ line, argv }`. There is no `skills` field.
- `next` is `{ command, cursor? }`, rendered by the framework, and may name the same call with unchanged input ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)).
- A dry run runs `plan`, never `apply`, and one that succeeds ends with one `{"dryRun":{"command":…}}` line naming the call to run, with the exceptions and limits [contract.md's dry-run section](../../packages/agentcli/docs/contract.md#a-dry-run-hands-back-the-call) states ([ADR 0001](../../docs/adr/0001-dry-run-via-plan-apply.md), [ADR 0010](../../docs/adr/0010-confirm-names-the-target.md)).
- A Target never comes from a default, a config file or the env file; a `destructive` call restates it in `--confirm` ([ADR 0010](../../docs/adr/0010-confirm-names-the-target.md)).
- A job waits until done or the wait ends: `MAX_WAIT_S` = `DEFAULT_WAIT_S` = 600, `--wait` only lowers it, and a wait that runs out, or SIGTERM while polling, returns the latest status as data with `next` and exit 0 ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)).
- A call cancelled by SIGINT or SIGTERM that ends within the grace returns its own outcome and Error Line; past the grace it exits 130 or 143 with no Error Line, except a write job whose `apply` started a job and saw no status yet, which ends with a `CANCELLED` Error Line naming the status command ([resources](../resources/spec.md)).
- No prompts; a write to a closed stdout or stderr is dropped silently, and the call exits with its own code ([testkit](../testkit/spec.md)).
- The data of the library commands: `setup` and `update` ([setup](../setup/spec.md), [skills](../skills/spec.md)), `login`'s `pending | signed-in` union, whose `pending` ends stderr with `next` (a Framework Line, not a data field), `logout`'s `{ revoked, cleared }`, and `status`'s `signedIn` union ([sign-in](../sign-in/spec.md)).

Operator-facing:

- The env file's location and precedence ([ADR 0005](../../docs/adr/0005-env-file-under-the-environment.md)).
- The token variable overrides stored tokens ([ADR 0013](../../docs/adr/0013-sign-in-tokens-behind-a-resource.md)).
- The on-disk layout: the config folder `$XDG_CONFIG_HOME/<cli>` (else `~/.config/<cli>`) holding the env file, `skills.json`, and an `auth/` folder (0700) with `tokens.json` and `device.json`, and the lock files `lock` and `lock.takeover` only while a call reads or changes the store; Skills in `~/.agents/skills/<name>` with a link in each harness folder ([ADR 0009](../../docs/adr/0009-setup-installs-with-the-npm-beside-node.md), [ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md)).

### Before the release

- ADRs 0010–0014 are each accepted or superseded.

## Gate

- Two real CLIs on agentcli pass `checkConformance` and the eval: the ztask-cli branch that replaces agent-cli with agentcli, and `gh-agent` (`examples/github`), which signs in to GitHub with `@duyquangnvx/agentcli-auth` ([sign-in issue 06](../sign-in/issues/06-check-a-real-provider.md#answer)).
- Passing the eval means each of the CLI's own tasks completes in at least 4 of 5 scored runs in the with-Skill mode (decided 2026-11-22): `setup` always installs the Skill, so that is how agents meet the CLI. The report's Gate table also shows without-Skill, which does not count.
- The testkit runs `setup --dry-run`, whose plan asks the registry, so the gate needs network access.

## Out of scope

- `deprecated` fields: an alias mechanism comes when a real CLI renames a flag.
