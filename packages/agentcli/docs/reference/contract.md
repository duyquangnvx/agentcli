---
title: Contract
description: What every agentcli CLI promises its callers, from streams and exit codes to global flags, Command Line grammar and Error Codes.
type: reference
version: 0.3.x
related: [define-command, create-cli, testkit]
---

# Contract

The Contract is the behaviour that every CLI built with agentcli shows its callers, whatever its commands do. A calling agent can rely on it without reading the CLI's code. A CLI author needs it to know what their `errors` and output turn into. The package's semver versions the Contract, and [`checkConformance`](testkit.md) checks it. Each CLI states the short form at the end of its own root `--help`, and the full form under `help output`.

## Streams

A call writes as follows when stdout is not a terminal, or when `--json` is given:

| Outcome | stdout | Last line of stderr | Exit |
|---|---|---|---|
| Success | The data as one JSON value, or `null` when there is none | Nothing from the framework | 0 |
| Success, with more to come | The data | `{"next":{"command":"...","cursor":"..."}}` | 0 |
| Dry run | What would change | `{"dryRun":{"command":"..."}}` | 0 |
| Failure | Nothing | `{"error":{"code","message","hint"?,"details"?,"applied"?,"retryable"}}` | 1–5 |

- That last line is the Framework Line: a JSON object keyed `error`, `next` or `dryRun`, last on stderr. Everything the command logs with `ctx.log` comes before it.
- The Framework Line is written before the data, so under `2>&1` it comes first.
- `next` continues a result. For a List Command it is the next page, and `cursor` is set; under `--export`, it is the export from where it stopped, into a new file. For a Job Command whose wait ended, it is the check that waits again. For a write that is still waiting (`ctx.again`), it is the same call, which the caller repeats. A caller runs `next.command` as it is.
- `dryRun.command` is the call that makes the change. For a destructive command it already includes `--confirm`.
- `retryable` is `true` exactly when the Exit Class is `retryable`. In that case the same call may succeed later without changes.
- `applied` is the Applied Part: what a write had already changed when it failed part-way, in the shape its `--schema` publishes as `applied`. The failure keeps its own code, Exit Class and details, and its hint ends by saying to finish with only the rest. A `retryable` failure stays `retryable`, but re-running the whole call is safe only when the write is idempotent, such as one that sets values; otherwise re-run with only what `applied` leaves out.
- A failure that is a bug in the CLI (`INTERNAL`) puts the stack trace on stderr before the Error Line.

On a terminal, without `--json`, the same outcomes print as text for a person. The data goes through the command's `render`, or else is pretty JSON. A failure prints `error [CODE]: message` followed by `  hint: ...` and, when it carries one, `  applied: <JSON>`. `next` reads `more: <call>`, `still running: <call>` or `waiting: <call>`. A dry run reads `dry run: nothing was changed` followed by `run: <call>`.

## Exit Classes

| Exit | Class | Means | What a caller does |
|---|---|---|---|
| 0 | ok | Success | Read stdout. |
| 1 | failure | It failed, and re-running as it is will not help | Read the hint. |
| 2 | usage | Called wrongly: a flag, input value or variable | Fix the call as the hint says. |
| 3 | not found | What the call names does not exist | Check the name or id. |
| 4 | retryable | A temporary failure | Re-run the same call, after `details.retryAt` when it is set. |
| 5 | permission | Not allowed, or not signed in | Fix access, or ask the Operator. |
| 130, 143 | — | Cancelled by a signal; see [Cancelling a call](#cancelling-a-call) | — |

`INTERNAL`, `OUTPUT_INVALID` and `UNSAFE_METHOD_IN_PLAN` mean a bug in the CLI, not in how it was called.

## Cancelling a call

SIGINT or SIGTERM cancels a call: `ctx.signal` aborts, and requests in flight are cancelled. A call that ends within 2 s keeps its own outcome. Past that, its Resources are disposed, their disposes sharing one 2 s, and the call exits 130 for SIGINT or 143 for SIGTERM, with no Framework Line. The exceptions are a write job that had already started its work, whose last line is then a `CANCELLED` Error Line whose hint names the call that checks on the job, and a write that had reported its Applied Part, whose `CANCELLED` Error Line carries it as `applied`. A second signal exits at once; a launcher that forwards signals, such as `npm` or `npx`, can deliver one Ctrl-C twice.

This section holds on POSIX only. On Windows, `child.kill()` ends the process at once (TerminateProcess), with no grace and none of these exit codes.

## The Command Line

- A call is the CLI's name, the command path (`acme deploy status`), then the command's flags and positionals, in any order, except that a positional does not come right after an array flag's value.
- The global flags are `--help`, `--schema`, `--json`, `--input`, `--fields`, `--dry-run` and `--version`.
- `--help` on the root, a group or a command prints help. `help <command>` reads as `<command> --help`. `help output` and `help errors` print the Help Topics: this page's streams, Framework Lines and exit codes, and every Error Code with its exit code.
- `--version` on the root or a group prints `{ "version", "docs", "changelog", "latest", "upToDate" }`. `latest` is the newest version the registry had at the last [Update Check](setup.md#the-update-check), and `upToDate` whether the running version is that one or newer; both are `null` when there is no answer, so `null` means unknown, never up to date.
- `--schema` prints JSON Schema for the input and output of the CLI or of one command, along with env, Error Codes, effect, Target, what the command requires of the Resources it uses, examples and the docs folder. A schema there that holds a `$ref` carries its own `$id`, `tag:duyquangnvx.github.io,2026:<cli>:<version>:<command words joined by :>:<input|output|env>` with each part percent-encoded, so its `#` references resolve within it; see [ADR 0034](../../../../docs/adr/0034-an-embedded-schema-carries-its-own-id.md).
- `--input <json|@file|->` gives the whole input as JSON, and flags override its fields. `--input -` reads piped stdin and fails as `STDIN_IS_TTY` on a terminal.
- `--fields a,b.c` keeps only those dot-paths of the result. Arrays are projected item by item. A path the output schema rules out fails as `UNKNOWN_FIELD` before the command runs.
- `--dry-run` runs only `plan` on a write or destructive command. It first makes every check the call makes before its first change, its Resources included, so it fails where the call would, such as `AUTH_REQUIRED` when nobody is signed in ([ADR 0037](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0037-a-dry-run-checks-what-the-call-would.md)). On a read command it fails as `DRY_RUN_UNSUPPORTED`.
- Commands add flags of their own: `--confirm`, which repeats the Target, on a destructive command; `--limit`, `--cursor`, `--export` and `--output-dir` on a List Command, where `--export` writes every page into one JSONL Output File and `--limit` is then the total ([define-command](define-command.md#export)); and `--wait`, in seconds, on a Job Command.
- Each input field is `--kebab-case` of its key. Write `--name value` or `--name=value`. A boolean is a switch, `--name` or `--no-name`. An array flag repeats, splits on commas, or takes a JSON array for an item holding a comma, and an array positional splits on commas and takes a JSON array the same way ([ADR 0036](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0036-commas-split-array-positionals.md)); an array of objects or JSON repeats or takes one JSON array, since a comma there is JSON syntax; a bare word right after its value fails `UNEXPECTED_ARGUMENT`, so a positional after it goes after `--` or another flag. An object field takes JSON. A record field, an object with open keys such as `z.record(z.string(), z.string())`, repeats `--name key=value`, split at the first `=` with the value taken whole, commas included, or takes a JSON object, and the forms merge; a key given twice fails `REPEATED_FLAG`, and a word with no `=` fails `INVALID_INPUT` ([ADR 0042](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0042-a-record-flag-takes-key-value-pairs.md)). Any other flag, a switch or a global flag included, is given at most once: `--draft --no-draft` or a second `--limit` fails `REPEATED_FLAG` naming the flag before the command runs, as does a field given both as a positional and as its flag ([ADR 0041](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0041-a-flag-that-is-not-an-array-is-given-once.md)). A number is written as a JSON number and an integer in decimal digits, so `0x2`, `1e1` for an integer, or ` 2` fails `INVALID_INPUT` naming the flag ([ADR 0038](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0038-number-flags-read-json-numbers.md)); a negative number may be a positional.
- There are no short flags. `-x` fails as `UNKNOWN_FLAG`. Put a value that starts with a dash after `--`.
- An unknown command or flag fails with a "did you mean" hint when a close name exists.
- Every input has exactly one shortest Command Line, and parsing it gives back that input. That is the form the framework uses whenever it hands back a call in `next`, `dryRun` or a hint.
- Every Command Line the CLI prints, in `next`, `dryRun`, a hint, `details` or an example, is POSIX sh words: a word that needs quoting, or starts with `=`, goes in single quotes, and a `'` inside it becomes `'\''`. It runs as printed in sh, bash, zsh and Git Bash, but not in PowerShell or cmd.exe, which quote differently. From another shell, run it under sh, or pass the values with `--input @file.json`. Git Bash rewrites a word that looks like a POSIX path, such as `/tmp/a.png`, when it starts a Windows program, quoted or not; set `MSYS_NO_PATHCONV=1` to keep it as printed.

## Environment

A command reads only the variables it declares. Help, `--schema` and the `MISSING_ENV` and `ENV_INVALID` errors name those variables, never their values. An empty value counts as unset. Under `main()`, the variables are also read from `<config folder>/.env`, and the environment wins. See [createCli](create-cli.md#the-env-file). The framework itself reads `HOME`, `XDG_CONFIG_HOME`, and, under `main()`, the proxy variables `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, from the process environment only; see [cli.main](create-cli.md#climain). A command that [saves files](define-command.md#output-files) also reads `AGENTCLI_OUTPUT_DIR`, which its help and `--schema` list.

## Error Codes

These are the codes the framework raises for every command, and the codes the subpaths' commands and Resource declare. A CLI's own codes appear in its `--schema` and in each command's help. A CLI cannot declare a code that the framework uses, nor `CANCELLED`.

| Code | Exit | Declared by | Meaning |
|---|---|---|---|
| `INTERNAL` | 1 | framework | The command crashed; a bug in the CLI. |
| `OUTPUT_INVALID` | 1 | framework | The command returned data its output schema rejects or JSON cannot hold; a bug in the CLI. |
| `UNKNOWN_COMMAND` | 2 | framework | No command has that name. |
| `UNKNOWN_FLAG` | 2 | framework | A flag the command does not take. |
| `MISSING_VALUE` | 2 | framework | A flag that takes a value was given none. |
| `UNEXPECTED_ARGUMENT` | 2 | framework | A positional argument the command does not take, or a bare word right after an array flag's value. |
| `REPEATED_FLAG` | 2 | framework | A flag that takes one value, or a record flag's key, was given more than once. |
| `INVALID_INPUT` | 2 | framework | The input fails the command's input schema. |
| `INVALID_JSON` | 2 | framework | A value that must be JSON does not parse. |
| `STDIN_IS_TTY` | 2 | framework | --input - was given, but stdin is a terminal rather than a pipe. |
| `UNKNOWN_FIELD` | 2 | framework | A --fields path the output schema rules out. |
| `DRY_RUN_UNSUPPORTED` | 2 | framework | --dry-run was given to a command that only reads. |
| `CONFIRMATION_REQUIRED` | 2 | framework | A destructive command was called without --confirm naming its Target. |
| `CONFIRMATION_MISMATCH` | 2 | framework | --confirm names something other than the destructive command's Target. |
| `MISSING_ENV` | 2 | framework | A variable the command needs is not set. |
| `ENV_INVALID` | 2 | framework | A variable the command reads has a malformed value. |
| `ENV_FILE_UNREADABLE` | 5 | framework | The env file in the CLI's config folder exists but cannot be read. |
| `UNAVAILABLE` | 4 | framework | The server could not be reached, or turned the request away; re-running the same call is safe. |
| `UNANSWERED` | 1 | framework | A request that is not idempotent got no answer, so it may have taken effect; check before re-running. |
| `CONNECTION_NOT_SECURE` | 1 | framework | The server's certificate failed verification during the TLS handshake; re-running is safe but fails the same way until it is fixed. |
| `CLI_TOO_OLD` | 1 | framework | The CLI's server refuses this version as older than the minimum it names; update the CLI, then re-run. |
| `UNSAFE_METHOD_IN_PLAN` | 1 | framework | The command's plan sent a request whose method may change data; a bug in the CLI. |
| `FILE_NOT_FOUND` | 2 | framework | No file at the given path. |
| `NOT_A_FILE` | 2 | framework | The given path is a directory or another non-file. |
| `FILE_ACCESS_DENIED` | 5 | framework | The file exists but cannot be read. |
| `OUTPUT_NOT_WRITABLE` | 5 | framework | The Output Folder cannot be created or written, such as in a read-only sandbox; the message names it, and the hint names AGENTCLI_OUTPUT_DIR and --output-dir. |
| `AUTH_REQUIRED` | 5 | `auth` | No token: the Operator is not signed in, or the API rejected the token twice; the hint is the call that signs in. |
| `SCOPE_NOT_GRANTED` | 5 | `auth` | The stored sign-in was not granted a scope the command needs, so the call was not sent; details.needed lists what the command needs, details.missing what the sign-in lacks and details.granted what it holds, and the hint is how to sign in with them. |
| `TOKEN_REJECTED` | 4 | `auth` | The API rejected the access token and a fresh one is stored; re-running the same call is safe. |
| `TOKEN_STORE_UNREADABLE` | 1 | `auth`, `login`, `logout`, `status` | A file in the CLI's token store cannot be read or is damaged; the hint is the call that clears it. |
| `TOKEN_STORE_BUSY` | 4 | `auth`, `login`, `logout`, `status` | Another call held the token store's lock past the wait, kept replacing or holding a store file it read, or the wait was cancelled; re-running the same call is safe. |
| `TOKEN_STORE_UNAVAILABLE` | 1 | `auth`, `login` | The token store cannot be used on this machine: the OS credential store that keeps the refresh token could not be reached or refused it, such as a locked keychain or no Secret Service, or the store folder could not be created, such as when XDG_CONFIG_HOME is a file; the message names which, with the reason, and the hint names AGENTCLI_TOKEN_STORE=file for the credential store, or the folder and XDG_CONFIG_HOME. |
| `AUTH_PROVIDER_INVALID` | 1 | `auth`, `login` | The sign-in provider gave an answer that cannot be used; details.error holds its OAuth error code when it sent one, beside any of the provider's identifiers the Device Grant adds. |
| `ACCOUNT_REQUIRED` | 2 | `auth`, `logout`, with identify | The call names no Account with --account, by its key or its label, and must: it changes an Account's data, it is logout, or it reads while several Accounts are signed in; the message and details.accounts name those signed in. |
| `ACCOUNT_AMBIGUOUS` | 2 | `auth`, `logout`, with identify | --account names several signed-in Accounts, by their labels or as one's key and another's label; the message lists them as key (label), as details.accounts does, so name the Account by its key. |
| `ACCOUNT_NOT_FOUND` | 2 | `auth`, with identify | --account names none of the Accounts signed in, by its key or its label; details.accounts lists those signed in, so name one of them, or run login to sign in another. |
| `ACCOUNT_WITH_TOKEN` | 2 | `auth`, with identify | --account was given while the token variable is set: that token decides the Account, so drop --account or unset the variable. |
| `SERVER_REQUIRED` | 2 | `auth`, `status`, with a variable in env | The call changes data and names no Server with --server; the message names the Server the environment picks by its origin, and its name when the CLI gives one, and the hint the variables that pick it, so check it is the one meant before naming it. |
| `SERVER_MISMATCH` | 2 | `auth`, `status`, with a variable in env | --server names another Server than the one the environment picks, which the message names by its origin, and its name when the CLI gives one; --server never picks, so set the variables the hint names to pick the Server meant. |
| `LOGIN_DENIED` | 1 | `login` | The Operator denied the sign-in at the provider; tell them, and run login again only if they ask. |
| `LOGIN_CANCELLED` | 1 | `login` | The pending sign-in this call polled was cleared, as by a logout, or replaced by another login's, so nothing was stored; run login again only if the Operator wants to sign in. |
| `AUTH_TIMEOUT` | 1 | `login` | The browser sign-in was not finished before its flow expired, or its redirect never reached the listener on the machine running the CLI; run login again, and open its URL in a browser on that machine. |
| `LOGIN_LISTENER_FAILED` | 1 | `login` | The listener that waits for the browser's redirect on 127.0.0.1 could not start, as when the CLI runs through cli.run rather than main(), or stopped without an outcome; the message says why, and the next login starts a new one. |
| `NPM_FAILED` | 1 | `setup`, `update` | npm exited non-zero, was stopped by a signal, or printed no single absolute global prefix; details hold its arguments and its stderr or stdout. |
| `PACKAGE_NOT_FOUND` | 1 | `setup`, `update` | The registry has no such package; details name the package and the registry. |
| `WRITE_DENIED` | 5 | `setup`, `update` | The filesystem denied access to the npm prefix, the package's own files, a Skill's folders or skills.json. |
| `SKILL_CONFLICT` | 1 | `setup`, `update` | A Skill's copy or link path is in the way: skills.json does not record it and it is not the same Skill to adopt, a recorded link points elsewhere, or the backup of a Skill to adopt would go through something other than a real folder or over something already there. Or, before npm install, a file, a symlink to a file, a dangling symlink or a symlink loop is at or above ~/.agents/skills, or a file, a symlink to a file or a dangling symlink is at or above a links folder (below CLAUDE_CONFIG_DIR for the default one; at or above it fails ENV_INVALID). details.path names it. See [Checking the Skill folders](setup.md#checking-the-skill-folders). |
| `SKILL_MISSING` | 1 | `setup`, `update` | The installed package lacks a declared Skill's SKILL.md, so the Skills on the machine were left as they were. |
| `RECORD_INVALID` | 1 | `setup`, `update` | skills.json is not JSON of the record's shape; details.path names it. |
| `SKILL_INVALID` | 1 | `setup`, `update` | The running package, the registry or the installed package declares Skills or a docs folder that cannot be installed; details.issues lists them. |
| `NOT_GLOBAL_INSTALL` | 2 | `update` | update was run from something other than an npm global install; the hint is the command that installs one. |

A Resource that wraps an [API Client](http.md#error-codes) declares its codes, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `REJECTED`, `CONFLICT`, `OFF_ORIGIN` and `INVALID`, as the CLI's own. `auth` is the Resource from [`oauth()`](auth.md). Its codes join every command that uses it. `login`, `logout` and `status` are the commands from `oauth()`, and `setup` and `update` come from [`globalSetup()`](setup.md).
