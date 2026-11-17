# Version 1.0

Status: needs-info

## Why

From 1.0 the runtime contract is a public API under semver, so CLIs built on agentcli can rely on it. Phase 4 of the [2026-11-16 draft](../completion/draft-2026-11-16.md). Sprint 9 of [the completion map](../completion/map.md).

## Decisions

- `docs/contract.md` states the runtime contract, linking each rule to its ADR: stdout holds only data, the Error Line, Exit Classes, the framework line before data, `next`, dry run and `--confirm`, `--wait`, no prompts, a closed pipe.
- From 1.0, a change to anything in `docs/contract.md` is a major version.
- The testkit's checks are the executable form of `docs/contract.md`: each rule names its check.
- A field may be marked `.meta({ deprecated: true })`: help and `--schema` show it as deprecated and it is still accepted, so a CLI can rename a flag after 1.0 without breaking the Skills that call the old name.
- AGENTS.md's "Project status" changes with the release: breaking changes to `docs/contract.md` are no longer welcome.

## Gate

- Two real CLIs on agentcli pass the testkit and run through the eval. The first is the ztask-cli branch that replaces agent-cli with agentcli. The second is a planned CLI that manages a Facebook Page through the Graph API, not yet written (needs-info until it exists).
