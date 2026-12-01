---
status: accepted
---

# A Dry Run checks what the call would

Amends [ADR 0001](0001-dry-run-via-plan-apply.md) and [ADR 0013](0013-sign-in-tokens-behind-a-resource.md). A Dry Run reports what would change, and it also makes every check the call makes before its first change: the command's Resources are created before `plan`, so a Dry Run fails `AUTH_REQUIRED` when nobody is signed in, `ACCOUNT_REQUIRED` when `--account` is missing on a CLI with Accounts, and `SCOPE_NOT_GRANTED` (ADR 0035) as the call would, even when `plan` never reads the token. An agent runs the call a Dry Run hands back as written, so a Dry Run that succeeds must mean the call will not fail on a check it could have made first, as AWS's `--dry-run` answers `UnauthorizedOperation` rather than `DryRunOperation`. A Dry Run therefore needs a sign-in, and works offline only when the token comes from the environment.

The refresh in `create` (ADR 0013) runs on a Dry Run for this reason too: a refresh token the provider no longer takes fails the Dry Run `AUTH_REQUIRED`, rather than the apply that follows it. A refusal only the server makes when the change is sent, such as a 403 or a conflict, stays outside what a Dry Run can report.

## Considered Options

- A Dry Run that needs only what `plan` reads, by creating a Resource on its first use or by a Resource declaring that `plan` does not need it: rejected. With two Accounts signed in and no `--account`, the Dry Run would succeed and hand back a call without `--account`, which then fails `ACCOUNT_REQUIRED`; a signed-out Dry Run would hand back a call that fails `AUTH_REQUIRED`.
- A Dry Run that exits 0 with the changes and a warning that the call would fail: rejected. The exit code and the result would say opposite things, and an agent reads the exit code first.
