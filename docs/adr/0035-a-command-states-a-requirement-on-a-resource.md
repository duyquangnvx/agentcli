---
status: accepted
---

# A command states a Requirement on a Resource it uses

Amends [ADR 0011](0011-resources-declared-per-command.md) and [ADR 0030](0030-a-resource-declares-input.md). A command whose API call needs an OAuth scope the stored sign-in lacks found out only from the API's refusal, after the agent had spent the call: `yt` asks Google for four scopes, and Google's consent screen lets the person untick any of them. The agent needs to read what a command needs before calling it, and the kernel names no OAuth concept.

So `defineResource()` takes `requires`, a Zod schema for what a command may ask of it, and a command states one Requirement per Resource it uses, directly or through another Resource, as `requires: [signIn.auth.requiring({ scope: ["youtube.force-ssl"] })]`. Only the command states it; a Resource in between, such as `github`, does not. `create` reads it in `ctx.requires`, as it reads `ctx.effect`. The fields the Resource's schema names are what help and `--schema` show, joined across the Resources a command uses as `env` is, so the kernel never learns the word scope. A Requirement on a Resource the command does not use, or one its schema refuses, is a `createCli` issue (ADR 0002).

`auth` compares by RFC 6749 §3.3: every scope-token the command requires must be among the granted scope's space-separated tokens. It checks after picking the token, `AUTH_REQUIRED` and the `ACCOUNT_*` errors, and after any refresh, since a refresh may narrow the scope. A missing token fails `SCOPE_NOT_GRANTED`, exit class `permission`, with `needed`, `missing`, `granted` and, with Accounts, `account` in its details, before `plan`, so a dry run reports it too. Its hint says to run `login` and approve the missing scopes, unless `oauth({ scopeHint })` writes it, as a CLI that picks its scope with a variable before `login` does. A token from `tokenEnv`, or a Token Set with no stored scope, which RFC 6749 §5.1 allows when the grant matches the request, runs unchecked: there is nothing to compare, and the API still refuses. `SCOPE_NOT_GRANTED` joins the errors of every command that uses `auth`, as `AUTH_REQUIRED` does.

## Considered Options

- `defineCommand({ scope })`: rejected. The kernel would hold an OAuth concept.
- `ctx.auth.require(scope)` at the start of `run`: rejected. It saves the API call but not the agent's call, since neither help nor `--schema` shows what the command needs.
- Scope following the command's Effect: rejected. It fits a `read`/`write` scope but not `yt`'s, which follow the API a command calls.
- A comparison the Grant or CLI supplies, or a table of scopes that imply others: deferred until a CLI needs one; GitHub's comma-joined, hierarchical scopes have no user, as `gh-agent` signs in as a GitHub App, whose tokens carry no scope.
- Declaring `SCOPE_NOT_GRANTED` only on commands with a scope Requirement: rejected. The kernel would need Resource errors that depend on a Requirement, for one Resource.
- Failing when no scope is stored: rejected. Every personal access token and every provider that omits scope would be blocked.
