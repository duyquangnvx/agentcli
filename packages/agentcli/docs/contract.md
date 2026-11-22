# The runtime contract

What every CLI built on agentcli promises the agent that calls it and the Operator who installs it. agentcli versions this contract by semver: removing or changing a promise is a major release, an addition, such as a new framework Error Code, `--schema` field or global flag, is a minor one, and a wording-only edit is a patch.

**For CLI authors:** your callers rely on these promises, so an agentcli major that changes one is a major for your CLI too.

Each rule names what shows or guarantees it: a check of `checkConformance` from `@duyquangnvx/agentcli-testkit` (see [the checks](how-to/check-conformance.md#the-checks)), which a spawned binary shows; otherwise an exported type, an ADR, or the kernel's own tests where a spawned binary cannot show it.

## For the caller

### stdout holds only data

A call prints its data, and nothing else, as one JSON value on stdout when piped or given `--json`, `null` when there is none. A failure prints nothing on stdout. The framework writes at most one line of its own to stderr, the Framework Line: a JSON object keyed `error`, `next` or `dryRun`, last on stderr, after every log line. It is written before the data, so under `2>&1` it comes first. Piped output holds no ANSI escape.

Shown by `stdout-json`, `error-line`, `framework-line-first` and `no-ansi`. [ADR 0006](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0006-stdout-only-data.md).

### The Error Line, Exit Classes and Error Codes

A failure ends stderr with an Error Line, `{"error":{"code","message","hint"?,"details"?,"retryable"}}`, and exits with the Exit Class of its code: 1 failure, 2 usage, 3 not found, 4 retryable, 5 permission; 0 is success. `retryable` is true exactly for Exit Class 4. Every code a call can fail with is declared in `--schema`, on the command or among the framework's codes at the root, and each Error Code below is a stable name.

The framework's codes, at the root of `--schema`:

| Code | Exit |
|---|---|
| `INTERNAL`, `OUTPUT_INVALID`, `UNSAFE_METHOD_IN_PLAN`, `UNANSWERED`, `CONNECTION_NOT_SECURE` | 1 |
| `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `UNKNOWN_FIELD`, `MISSING_VALUE`, `UNEXPECTED_ARGUMENT`, `INVALID_INPUT`, `INVALID_JSON`, `STDIN_IS_TTY`, `DRY_RUN_UNSUPPORTED`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_MISMATCH`, `MISSING_ENV`, `ENV_INVALID`, `FILE_NOT_FOUND`, `NOT_A_FILE` | 2 |
| `UNAVAILABLE` | 4 |
| `ENV_FILE_UNREADABLE`, `FILE_ACCESS_DENIED` | 5 |

`INTERNAL`, `OUTPUT_INVALID` and `UNSAFE_METHOD_IN_PLAN` mean a bug in the CLI. `UNAVAILABLE` means re-running the same call is safe; `UNANSWERED` means a request that changes data got no answer and may have taken effect ([ADR 0004](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0004-the-rerun-is-the-retry.md)).

`setup` and `update` from `@duyquangnvx/agentcli-setup` declare `NPM_FAILED`, `PACKAGE_NOT_FOUND`, `SKILL_CONFLICT`, `SKILL_MISSING`, `RECORD_INVALID` and `SKILL_INVALID` (1) and `WRITE_DENIED` (5); `update` also declares `NOT_GLOBAL_INSTALL` (2).

The `auth` Resource from `@duyquangnvx/agentcli-auth`, and so every command that uses it, declares `AUTH_REQUIRED` (5), `TOKEN_REJECTED` (4), `TOKEN_STORE_UNREADABLE` (1), `TOKEN_STORE_BUSY` (4) and `AUTH_PROVIDER_INVALID` (1). `login` declares `TOKEN_STORE_UNREADABLE`, `TOKEN_STORE_BUSY`, `AUTH_PROVIDER_INVALID` and `LOGIN_DENIED` (1); `logout` declares `TOKEN_STORE_UNREADABLE` and `TOKEN_STORE_BUSY`; `status` declares `TOKEN_STORE_UNREADABLE`.

Shown by `error-line`, `undeclared-code` and `internal-error`. Guaranteed by the types `ErrorBody` and `ErrorCodeDef`.

### Unknown names are usage errors

An unknown command fails as `UNKNOWN_COMMAND` and an unknown flag as `UNKNOWN_FLAG`, exit 2. The hint may suggest a close name; the call never runs it.

Shown by `usage-exit`.

### The Command Line

- The global flags are `--help`, `--schema`, `--json`, `--input`, `--fields`, `--dry-run` and `--version`. `--input @file` or `--input -` gives the whole input as JSON from a file or stdin, and flags override it; `--fields` keeps the listed dot-paths of the result.
- A List Command takes `--limit` and `--cursor`, a Job Command `--wait`, a `destructive` command `--confirm`.
- A flag of an array field splits its value on commas: `--tags home,food` is `--tags home --tags food` ([ADR 0008](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0008-commas-split-array-flags.md)).
- A switch never takes the next word: `--all false` fails as a usage error, and `--all=false` or `--no-all` turns it off.
- `-h` and a first word `help` read as `--help`, unless the CLI has its own `help` command.

Guaranteed by ADR 0008 and the kernel's `command-line.test.ts`; `--schema` publishes the global flags as `globalFlags`.

### `--schema`

Root `--schema` prints `{ name, version, description?, globalFlags, errors, commands, docs? }`. Each command is `{ command, description, usage, effect, target?, list?: { limit }, job?: { resume }, positionals?, input, output?, env?, errors?, examples? }`, each example `{ line, argv }`, with `input`, `output` and `env` as JSON Schema. `docs` is `{ path, files: [{ path, title }] }`, present when the CLI declares a docs folder.

Shown by `schema`, which reads it and runs each example's `argv`. Guaranteed by the types `CliDescription` and `CommandDescription`.

### `next` continues a result

A result with more to come ends stderr with `{"next":{"command","cursor"?}}`: the next page of a List Command, with its `cursor`; a job still running when the wait ends; or the same call again, input unchanged, when the work waits on something outside the CLI. The framework renders `command`, so it parses and runs a command of the CLI.

Shown by `list-limit` and `job-wait`. Guaranteed by the type `Next`. [ADR 0012](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0012-next-continues-a-result.md).

### A dry run hands back the call

`--dry-run` on a `write` or `destructive` command prints what would change and changes nothing; `--dry-run` on a `read` command fails as `DRY_RUN_UNSUPPORTED`. Every dry run ends stderr with one `{"dryRun":{"command"}}` line: the same call without `--dry-run`, `--fields` and `--json`, and with `--confirm <target>` for a `destructive` command.

Shown by `destructive-guard` and `framework-line-first`. Guaranteed by the type `DryRun`. [ADR 0001](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0001-dry-run-via-plan-apply.md), [ADR 0010](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0010-confirm-names-the-target.md).

### A destructive call names its Target

A `destructive` command runs only when `--confirm` repeats its Target, the input field `--schema` names as `target`: without it the call fails as `CONFIRMATION_REQUIRED`, with another value as `CONFIRMATION_MISMATCH`, both exit 2. A Target is a required input field, so it never comes from a default, a config file or the env file.

Shown by `destructive-guard`; a wrong `--confirm` stays in the kernel's `destructive-command.test.ts`, since the testkit never confirms a call. Guaranteed by the type `TargetOf`. [ADR 0010](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0010-confirm-names-the-target.md).

### A job waits, then hands back `next`

A Job Command waits until its work is done or the wait ends. `--wait <seconds>` is an integer from 0 to 600, default 600 (`DEFAULT_WAIT_S`), so it only lowers the wait. A wait that runs out, or SIGINT or SIGTERM while it polls, prints the latest status as data, ends stderr with `next` naming the status command, and exits 0.

Shown by `job-wait`. Guaranteed by `DEFAULT_WAIT_S`. [ADR 0012](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0012-next-continues-a-result.md).

### Cancelling a call

SIGINT or SIGTERM cancels a call. One that ends within 2 s keeps its own outcome and Framework Line. One still running 2 s after the signal exits 130 for SIGINT or 143 for SIGTERM, with no Framework Line; a second SIGINT exits 130 at once.

Shown by `sigterm-grace` for SIGTERM. [ADR 0011](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0011-resources-declared-per-command.md); SIGINT and the second signal are guaranteed by the kernel's `process.test.ts`.

### No prompts, and closed pipes

A call never prompts: it ends with stdin an open pipe nobody writes. A write to a closed stdout or stderr is dropped silently, with no stack, and the call exits with the code it would have with both open.

Shown by `stdin-closed` and `pipe-closed`.

### The library commands' data

- `setup` prints `{ package, from, latest, prefix, registry, skills }`: the npm package, the running version, the registry's latest version, which it installs, npm's global prefix, the registry (`null` for the one npm is configured with), and `skills: { add, replace, remove, kept, overwritten }`. `add` and `replace` hold `{ name, from, copy, links }`, `remove` holds `{ name, paths }`, `kept` and `overwritten` hold paths. `update` prints the same plus `upToDate`. Their dry run prints the same shape.
- `login` prints `{ "state": "pending", userCode, verificationUri, verificationUriComplete?, expiresAt }` and ends stderr with `next` repeating `login`, which waits for the Operator; or `{ "state": "signed-in" }`.
- `status` prints `{ "signedIn": false }` or `{ "signedIn": true, "source": "env" | "store", expiresAt? }`.

Guaranteed by each command's `output` in `--schema`, which a result that breaks it fails as `OUTPUT_INVALID`. [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md), [ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md), [ADR 0014](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0014-a-cli-ships-a-folder-of-skills.md).

## For the Operator

### The config folder and the env file

A CLI's config folder is `$XDG_CONFIG_HOME/<cli>` when that is set and not empty, else `~/.config/<cli>`. A command reads the variables it declares from the process environment, and those that are unset or empty there from the env file `.env` in that folder. An unreadable env file fails as `ENV_FILE_UNREADABLE`.

Guaranteed by `configDir`. [ADR 0005](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0005-env-file-under-the-environment.md).

### The token variable wins

A non-empty token variable, the `tokenEnv` a CLI passes to `oauth`, set in the environment or the env file, is sent instead of the stored sign-in.

[ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md).

### What is on disk

- The config folder holds the env file `.env`, `skills.json`, where `setup` and `update` record the Skills they installed, and `auth/`.
- `auth/`, mode 0700, holds `tokens.json`, the Token Set, and `device.json`, a pending sign-in, each mode 0600, and the lock files `lock` and `lock.takeover`.
- Each Skill is copied to `~/.agents/skills/<name>`, with a `docs` link to the installed package's docs folder, and linked from each harness's skills folder, `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`) unless the CLI names others.

Guaranteed by `configDir`. [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md), [ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md), [ADR 0014](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0014-a-cli-ships-a-folder-of-skills.md).
