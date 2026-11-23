# The runtime contract

What every CLI built on agentcli promises the agent that calls it and the Operator who installs it. agentcli versions this contract by semver: removing or changing a promise is a major release, an addition, such as a new framework Error Code, `--schema` field or global flag, is a minor one, and a wording-only edit is a patch.

**For CLI authors:** your callers rely on these promises, so an agentcli major that changes one is a major for your CLI too.

Each rule names what shows it: a check of `checkConformance` from `@duyquangnvx/agentcli/testkit` (see [the checks](how-to/check-conformance.md#the-checks)), run against a spawned binary, for the part that check judges; the kernel's or a library's own tests, by file and test name, for the rest; and the exported type or ADR that holds it.

## For the caller

### Output modes

A call is in JSON mode when stdout is not a terminal, or when it is given `--json`. In JSON mode:

- a success prints its data, and nothing else, as one JSON value on stdout, `null` when there is none;
- a failure prints nothing on stdout;
- the framework writes at most one line of its own to stderr, the Framework Line: a JSON object keyed `error`, `next` or `dryRun`, last on stderr, after every log line. It is written before the data, so under `2>&1` it comes first;
- what the framework writes holds no ANSI escape: the data is JSON, whose strings escape control characters, and so is the Framework Line. A log line is the CLI author's own text, written as given, so it holds an escape only if the author put one in. `ctx` does not say whether a terminal is attached, so an author keeps colour and other escapes out of `ctx.log`.

`--help` prints text in every mode. On a terminal without `--json`, the data is the command's own rendering or indented JSON, and the Framework Line is text instead: `error [CODE]: message` with an indented `hint:` line, `more:`, `still running:` or `waiting:` followed by the next call, and `dry run: nothing was changed` followed by `run:` and the call.

A caller that needs a machine-readable outcome pipes stdout or passes `--json`. Even then, a call ends with no Framework Line when it is cancelled past the grace without having started a job (see [Cancelling a call](#cancelling-a-call)), or when a `write` command returns `ctx.again` with input the Command Line cannot carry: it exits 0 with the data, and logs a line saying to repeat the call through `--input`.

Shown by `stdout-json`, `error-line`, `framework-line-first` and `no-ansi` for the calls they run; `no-ansi` fails a call whose piped stdout or stderr holds an escape, the author's log lines included. Shown in full by the kernel's `output.test.ts` ("a piped success prints the data alone as one compact JSON line, stderr empty", "a TTY failure prints nothing on stdout and the error as text on stderr", "--json=true forces JSON on a TTY, even when the command is unknown"), `help.test.ts` ("no args prints root help as plain text, listing each command"), `main.test.ts` ("a log written after the call ended never follows the Error Line", "main writes the next line, after the logs, before the data"), `list-command.test.ts` ("on a TTY next is written to stderr as more: <command>"), `job-command.test.ts` ("on a TTY a job still running prints its rendered status and still running: <command>"), `again.test.ts` ("on a TTY a ctx.again result ends with waiting: and the command", "a ctx.again result whose call cannot be rendered still prints its data, exits 0 and logs how to repeat it") and `write-command.test.ts` ("on a TTY a dry run shows the changes as JSON, says nothing changed and names the call to run"). [ADR 0006](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0006-stdout-only-data.md).

### The Error Line, Exit Classes and Error Codes

A failure in JSON mode ends stderr with an Error Line, `{"error":{"code","message","hint"?,"details"?,"retryable"}}`, and exits with an Exit Class: 1 failure, 2 usage, 3 not found, 4 retryable, 5 permission; 0 is success. `retryable` is true exactly when the exit code is 4.

A code exits with the Exit Class the table below or the command's `errors` in `--schema` gives it, with one exception: once a write job's `apply` has started a job, a failure keeps its code but a retryable one exits 1 with `retryable: false`, since re-running the write would start a second job, and every failure's `hint` names the call that checks on the job. So `UNAVAILABLE`, for one, can exit 1. A caller decides whether to re-run from `retryable` and the exit code, never from the code name alone.

Every code a call can fail with is declared in `--schema`, on the command or among the framework's codes at the root, except `CANCELLED`: the code of a call cancelled after it started a job (see [Cancelling a call](#cancelling-a-call)), which no command may declare. Each code below is a stable name.

`INTERNAL`, `OUTPUT_INVALID` and `UNSAFE_METHOD_IN_PLAN` mean a bug in the CLI. `UNAVAILABLE` means re-running the same call is safe; `UNANSWERED` means a request that changes data got no answer and may have taken effect ([ADR 0004](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0004-the-rerun-is-the-retry.md)). The framework's codes are at the root of `--schema`; the others are declared by the commands of `@duyquangnvx/agentcli/setup` and `@duyquangnvx/agentcli/auth`, and by its `auth` Resource on every command that uses it.

| Code | Exit | Declared by |
|---|---|---|
| `INTERNAL` | 1 | the framework |
| `OUTPUT_INVALID` | 1 | the framework |
| `UNSAFE_METHOD_IN_PLAN` | 1 | the framework |
| `UNANSWERED` | 1 | the framework |
| `CONNECTION_NOT_SECURE` | 1 | the framework |
| `UNKNOWN_COMMAND` | 2 | the framework |
| `UNKNOWN_FLAG` | 2 | the framework |
| `UNKNOWN_FIELD` | 2 | the framework |
| `MISSING_VALUE` | 2 | the framework |
| `UNEXPECTED_ARGUMENT` | 2 | the framework |
| `INVALID_INPUT` | 2 | the framework |
| `INVALID_JSON` | 2 | the framework |
| `STDIN_IS_TTY` | 2 | the framework |
| `DRY_RUN_UNSUPPORTED` | 2 | the framework |
| `CONFIRMATION_REQUIRED` | 2 | the framework |
| `CONFIRMATION_MISMATCH` | 2 | the framework |
| `MISSING_ENV` | 2 | the framework |
| `ENV_INVALID` | 2 | the framework |
| `FILE_NOT_FOUND` | 2 | the framework |
| `NOT_A_FILE` | 2 | the framework |
| `UNAVAILABLE` | 4 | the framework |
| `ENV_FILE_UNREADABLE` | 5 | the framework |
| `FILE_ACCESS_DENIED` | 5 | the framework |
| `NPM_FAILED` | 1 | `setup`, `update` |
| `PACKAGE_NOT_FOUND` | 1 | `setup`, `update` |
| `SKILL_CONFLICT` | 1 | `setup`, `update` |
| `SKILL_MISSING` | 1 | `setup`, `update` |
| `RECORD_INVALID` | 1 | `setup`, `update` |
| `SKILL_INVALID` | 1 | `setup`, `update` |
| `NOT_GLOBAL_INSTALL` | 2 | `update` |
| `WRITE_DENIED` | 5 | `setup`, `update` |
| `TOKEN_STORE_UNREADABLE` | 1 | `auth`, `login`, `logout`, `status` |
| `AUTH_PROVIDER_INVALID` | 1 | `auth`, `login` |
| `LOGIN_DENIED` | 1 | `login` |
| `TOKEN_REJECTED` | 4 | `auth` |
| `TOKEN_STORE_BUSY` | 4 | `auth`, `login`, `logout` |
| `AUTH_REQUIRED` | 5 | `auth` |

Shown by `error-line`, `undeclared-code` and `internal-error` for the calls they run. The table is checked against `--schema` by the kernel's, setup's and auth's `contract.test.ts`; the exception by the kernel's `job-command.test.ts` ("a check the server turns away after apply is no longer retryable: re-running would start another job") and `job-way-back.test.ts` ("after apply started the job, a retryable error thrown by render exits 1 with the way back"). Guaranteed by the types `ErrorBody` and `ErrorCodeDef`.

### Unknown names are usage errors

An unknown command fails as `UNKNOWN_COMMAND` and an unknown flag as `UNKNOWN_FLAG`, exit 2. The hint may suggest a close name; the call never runs it.

Shown by `usage-exit`, which checks the exit code. The codes and hints are shown by the kernel's `command-line.test.ts` ("an unknown flag fails exit 2 as UNKNOWN_FLAG", "an unknown command fails exit 2 as UNKNOWN_COMMAND", "a command typo hints the close name, also after help").

### The Command Line

- The global flags are `--help`, `--schema`, `--json`, `--input`, `--fields`, `--dry-run` and `--version`.
- A command takes `--help`, `--schema`, `--json`, `--input` and `--fields`, and `--dry-run` if it is `write` or `destructive`. The root and a group take `--help`, `--schema`, `--json` and `--version`; `--version` on a command is `UNKNOWN_FLAG`.
- `--input` gives the whole input as JSON, inline, from `@file`, or from stdin as `-`; flags override its fields. It must be a JSON object. An `@file` that does not exist or cannot be read fails as `INVALID_INPUT`, exit 2, not `FILE_NOT_FOUND`, which is for a file the command itself opens. `--input -` reads stdin to its end, so it waits while stdin is an open pipe, and fails as `STDIN_IS_TTY` when stdin is a terminal.
- `--fields` keeps the listed dot-paths of the result.
- A List Command takes `--limit` and `--cursor`, a Job Command `--wait`, a `destructive` command `--confirm`. `--confirm` is a flag of its own, never set by `--input`, and is parsed through the Target's schema before it is compared, so `--confirm 03` confirms a Target of `3`.
- A flag of an array field splits its value on commas, `--tags home,food` being `--tags home --tags food`, unless its items are objects or JSON; a value that is a JSON array is taken whole, and a positional never splits. A flag of any other field keeps its commas ([ADR 0008](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0008-commas-split-array-flags.md)).
- A switch never takes the next word: `--all false` fails as a usage error, and `--all=false` or `--no-all` turns it off.
- `-h` and a first word `help` read as `--help`, unless the CLI has its own `help` command.

Shown by the kernel's `command-line.test.ts` ("an array flag reads %s items", "a positional array keeps commas in its values", "a switch followed by true or false fails, naming the switch's forms, and runs nothing", "--no-<flag> sets a boolean false, and --flag=false does too"), `input.test.ts` ("--input - reads the JSON from stdin, quotes and escapes included", "--input - with stdin a terminal fails at once with STDIN_IS_TTY and points to @file", "--input that is not a JSON object fails exit 2", "--input @file that does not exist fails exit 2 INVALID_INPUT saying not found", "--input @directory fails exit 2 naming EISDIR, not not found"), `help.test.ts` ("help and -h read as --help, before or after the command", "--version is taken at the root or a group, not with a command") and `destructive-command.test.ts` ("--confirm is parsed through the Target's schema, so 03 confirms 3", "--confirm in --input is refused: it is a flag only"). `--schema` publishes the global flags as `globalFlags`, which `contract.test.ts` checks against the first bullet.

### `--schema`

Root `--schema` prints `{ name, version, description?, globalFlags, errors, commands, docs? }`. Each command is `{ command, description, usage, effect, target?, list?: { limit }, job?: { resume }, positionals?, input, output?, env?, errors?, examples? }`, each example `{ line, argv }`, with `input`, `output` and `env` as JSON Schema. `docs` is `{ path, files: [{ path, title }] }`, present when the CLI declares a docs folder.

Shown by the kernel's `help.test.ts` ("root --schema lists the commands in definition order and the framework's Error Codes once", "<cmd> --schema describes the command with input and output JSON Schema", "--schema lists examples as { line, argv }"). The `schema` check reads only the parts it needs and runs each example's `argv`. Guaranteed by the types `CliDescription` and `CommandDescription`.

### `next` continues a result

A result with more to come ends stderr with `{"next":{"command","cursor"?}}`: the next page of a List Command, with its `cursor`; a job still running when the wait ends; or the same call again, input unchanged, when a `write` command's `apply` returns `ctx.again` because the work waits on something outside the CLI. The framework renders `command`, so it parses and runs a command of the CLI.

Shown by the kernel's `list-command.test.ts` ("ctx.page ends stderr with next, the call that continues and its cursor"), `job-command.test.ts` ("a wait that runs out prints the latest status, exit 0, with next naming the status command without --wait") and `again.test.ts` ("a write command's apply returning ctx.again exits 0 with its output and the same call as next"). `list-limit` and `job-wait` accept a call with no `next`, and check only that a `next` given names a command of the CLI. Guaranteed by the type `Next`. [ADR 0012](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0012-next-continues-a-result.md).

### A dry run hands back the call

`--dry-run` on a `write` or `destructive` command runs `plan` and prints the changes it returns, and never runs `apply`. While `plan` runs, `ctx.fetch` and every Resource's `fetch` send only `GET`, `HEAD`, `OPTIONS` and `TRACE`; another method fails as `UNSAFE_METHOD_IN_PLAN` before it is sent. A Resource is still created as for a real call, so its `create` may change state of its own: the `auth` Resource, for one, may refresh and store a token. `--dry-run` on a `read` command fails as `DRY_RUN_UNSUPPORTED`.

A dry run that succeeds ends stderr with one `{"dryRun":{"command"}}` line: the same call, with the input as given rendered as flags, without `--dry-run`, `--fields`, `--json` and `--input`, and with `--confirm <target>` for a `destructive` command. A dry run that fails, as the real call would or because its call cannot be rendered as a Command Line, ends with an Error Line instead.

Shown by the kernel's `write-command.test.ts` ("--dry-run prints plan's changes, ends stderr with the call to run, and changes nothing", "the dry run's command is the call without --dry-run, --fields and --json, with --input as flags, and running it applies", "a dry run still fails as the real call would", "a dry run whose call no shell argument can carry fails as INVALID_INPUT before plan"), `fetch.test.ts` ("a POST from plan fails exit 1 UNSAFE_METHOD_IN_PLAN before it is sent: %j"), `resources.test.ts` ("a resource's client that POSTs in plan fails UNSAFE_METHOD_IN_PLAN, and POSTs in apply", "a POST from create still goes out on a dry run, as a token refresh does") and `destructive-command.test.ts` ("a dry run needs no --confirm, changes nothing, and hands back the call with --confirm naming the Target"). `destructive-guard` checks a `dryRun` line given, but accepts a dry run with none. Guaranteed by the type `DryRun`. [ADR 0001](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0001-dry-run-via-plan-apply.md), [ADR 0010](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0010-confirm-names-the-target.md).

### A destructive call names its Target

A `destructive` command runs only when `--confirm` repeats its Target, the input field `--schema` names as `target`: without it the call fails as `CONFIRMATION_REQUIRED`, with another value as `CONFIRMATION_MISMATCH`, both exit 2. A Target is a required input field, so it never comes from a default, a config file or the env file.

Shown by `destructive-guard`, which checks that a call without `--confirm` does not run. The codes are shown by the kernel's `destructive-command.test.ts` ("without --confirm a destructive command fails as CONFIRMATION_REQUIRED before its input is checked", "a --confirm that differs from the Target fails as CONFIRMATION_MISMATCH, naming both"). Guaranteed by the type `TargetOf`. [ADR 0010](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0010-confirm-names-the-target.md).

### A job waits, then hands back `next`

A Job Command checks its job, then waits and checks again until the job is done or the wait ends. `--wait <seconds>` is an integer from 0 to 600, default 600 (`DEFAULT_WAIT_S`), so it only lowers the wait. The wait counts from the start of the call, and bounds when a check may start, not how long one takes: `--wait 0` still checks once, and a check that hangs can keep the call past `--wait`.

Once a status was seen, a wait that runs out, or SIGINT or SIGTERM while the call waits or checks, prints the latest status as data, ends stderr with `next` naming the call that checks on the job, and exits 0. A signal before any status was seen lets the first check run to its end: the call ends with that check's outcome, or as [Cancelling a call](#cancelling-a-call) says if the check is still running past the grace.

Shown by the kernel's `job-command.test.ts` ("a wait that runs out prints the latest status, exit 0, with next naming the status command without --wait", "--wait 0 is exactly one check and no sleep", "no check starts at or after the deadline, even when a sleep ends late", "%s while waiting ends like a wait that ran out: the latest status, next, exit 0", "a signal during a check abandons it and ends with the latest status seen and next", "a signal before any status was seen ends as the check's failure; one during apply starts no check and names the status command"). `job-wait` checks only that a `next` given names a read job. Guaranteed by `DEFAULT_WAIT_S`. [ADR 0012](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0012-next-continues-a-result.md).

### Cancelling a call

SIGINT or SIGTERM cancels a call: the command's `ctx.signal` aborts. One that ends within 2 s keeps its own outcome and Framework Line. One still running 2 s after the signal exits 130 for SIGINT or 143 for SIGTERM, with no Framework Line, unless a write job's `apply` had started a job and no status was seen yet: then it ends stderr with a `CANCELLED` Error Line, `retryable: false`, whose `hint` names the call that checks on the job. A signal during `apply` of a write job that starts a job ends the same way, with no check started. A second signal, of either kind, exits at once with its own code, 130 or 143.

Whether or not it ends within the grace, the call disposes its Resources before it exits: one at a time, in the reverse of the order they were created, each `dispose` given its own 2 s, after which its `signal` aborts, a log line says it was not disposed, and the call moves on. A call that ends within the grace disposes when its command ends; one still running at the end of the grace starts disposing then, and exits 130 or 143 once every `dispose` has ended or run out of time. So a cancelled call can take up to 2 s plus 2 s for each Resource with a `dispose` after the signal, unless a second signal ends it sooner, without disposing.

Shown by the kernel's `resources.test.ts` ("a command using repo and the db repo uses gets one db, created first and disposed last", "a dispose past its grace leaves exit 0 and the data, is logged, and sees its signal aborted"), `process.test.ts` ("a first SIGINT to a command ignoring it exits 130 after the grace, its resources disposed, with no Error Line", "a second SIGINT exits 130 at once, skipping dispose") and `cancellation.test.ts` ("a create that settles after the grace is disposed, and its logs never follow the call's end").

Shown by `sigterm-grace` for SIGTERM, on an example whose own call takes 3 s or more and does not exit 143. That call runs once more and gets SIGTERM 2 s after it starts; one that ends before the signal gets no verdict. Sent the signal, it must exit on its own rather than die by it, and by when it exits after the signal:

| After SIGTERM | The call passes when it |
|---|---|
| up to 2.5 s | exits with any code, but not 143 together with a Framework Line |
| 2.5 s to 5 s | exits 143 with no Framework Line on any line of stderr |
| past 5 s | never: it gets SIGKILL and fails |

The 5 s are the 2 s grace, one Resource's 2 s `dispose` grace and 1 s of slack, counted from when the signal was sent. A call whose Resources take more than 2 s together to dispose can run past 5 s and fail. So can a command that ends on its own within the grace but whose disposing takes the call past 2.5 s, since from outside it looks like a call that ignored the grace.

Shown in full by the kernel's `process.test.ts` ("a first SIGINT to a command ignoring it exits 130 after the grace, its resources disposed, with no Error Line", "SIGTERM exits 143 after the grace", "a second SIGINT exits 130 at once, skipping dispose", "a second signal exits at once with its own code, whatever the first was"), `cancellation.test.ts` ("a command that ends on its own within the grace keeps its outcome"), `job-way-back.test.ts` ("after apply started the job, a check ignoring the signal past the grace ends 143 with an Error Line naming the status command") and `job-command.test.ts` ("a signal before any status was seen ends as the check's failure; one during apply starts no check and names the status command"). [ADR 0011](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0011-resources-declared-per-command.md).

### No prompts, and closed pipes

A call never prompts: unless it was given `--input -`, it ends while stdin is an open pipe nobody writes. A write to a closed stdout or stderr is dropped silently, with no stack, and the call exits with the code it would have with both open.

Shown by `stdin-closed`, and by `pipe-closed` on `read` examples. Shown in full by the kernel's `process.test.ts` ("with stdout closed a call prints no stack and exits 0", "with stderr closed a call exits 0", "a not-found failure with stderr closed still exits 3", "a not-found failure with stdout closed prints its Error Line and exits 3").

### The library commands' data

- `setup` prints `{ package, from, latest, prefix, registry, skills }`: the npm package, the running version, the registry's latest version, which it installs, npm's global prefix, the registry (`null` for the one npm is configured with), and `skills: { add, replace, remove, kept, overwritten }`. `add` and `replace` hold `{ name, from, copy, links }`, `remove` holds `{ name, paths }`, `kept` and `overwritten` hold paths. `update` prints the same plus `upToDate`. Their dry run prints the same shape.
- `login` prints `{ "state": "pending", userCode, verificationUri, verificationUriComplete?, expiresAt }` and ends stderr with `next` repeating `login`, which waits for the Operator; or `{ "state": "signed-in" }`. Its dry run prints `{ step }`, one of `"start"`, `"poll"` or `"signed-in"`.
- `logout` prints `{ revoked, cleared }`: whether the provider confirmed it revoked the stored token, and whether a stored sign-in or pending sign-in was cleared. Its dry run prints `{ revoke, clear }`, what it would do.
- `status` prints `{ "signedIn": false }` or `{ "signedIn": true, "source": "env" | "store", expiresAt? }`.

Guaranteed by each command's `output` in `--schema`, which a result that breaks it fails as `OUTPUT_INVALID`. Shown by auth's `login.test.ts` ("login --dry-run returns its plan, start, poll or start again once the flow expired, and sends no request"), `logout.test.ts` ("logout --dry-run returns { revoke, clear } and sends no request") and `status.test.ts`. [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md), [ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md), [ADR 0014](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0014-a-cli-ships-a-folder-of-skills.md).

## For the Operator

### The config folder and the env file

A CLI's config folder is `$XDG_CONFIG_HOME/<cli>` when that is set and not empty, else `~/.config/<cli>`. Only a call whose command, or a Resource it uses, declares env variables reads the env file `.env` in that folder: each variable comes from the process environment, or from the env file when it is unset or empty there. For such a call, an env file that exists but cannot be read fails as `ENV_FILE_UNREADABLE`, even when the process environment sets every variable. `--help`, `--schema` and `--version` never read it.

Shown by the kernel's `env-file.test.ts` ("a non-empty process value wins over the file; an empty one falls through to it", "an unreadable env file fails exit 5 ENV_FILE_UNREADABLE naming its path", "a command without env never reads the env file", "--help, --schema and --version never read the env file nor need the environment", "configDir is $XDG_CONFIG_HOME/<name>, else ~/.config/<name> when that is unset or empty"). Guaranteed by `configDir`. [ADR 0005](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0005-env-file-under-the-environment.md).

### The token variable wins

A non-empty token variable, the `tokenEnv` a CLI passes to `oauth`, set in the environment or the env file, is sent instead of the stored sign-in.

Shown by auth's `auth-env.test.ts` and `status.test.ts` ("status reads source: env with tokenEnv set, whatever the store holds"). [ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md).

### What is on disk

- The config folder holds the env file `.env`, `skills.json`, where `setup` and `update` record the Skills they installed, and `auth/`.
- `auth/`, mode 0700, holds `tokens.json`, the Token Set, and `device.json`, a pending sign-in, each mode 0600. The lock files `lock` and `lock.takeover` exist there only while a call is reading or changing the store, except when that call was killed, as by SIGKILL, before it removed them. The next call takes over a `lock` whose process no longer exists on this machine or that was taken more than 60 s ago, and a `lock.takeover` older than 10 s; a call that finds a live, recent lock waits up to 45 s, then fails as `TOKEN_STORE_BUSY`.
- Each Skill is copied to `~/.agents/skills/<name>` and linked from each harness's skills folder, `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`) unless the CLI names others. When the package declares a docs folder, each Skill gets a `docs` link to the installed package's copy of it, or a copy of the folder where a symlink cannot be made.

Shown by auth's `lock.test.ts` ("auth/ is made 0700, also when it already existed as 0755, and tokens.json is 0600", "a lock file left by a pid that does not exist does not block the next call", "a lock older than LOCK_STALE_MS is taken over even when its pid exists", "a held lock fails as busy after LOCK_WAIT_MS, polling every LOCK_POLL_MS, and the work never runs"), `login.test.ts` ("a second login after the Operator approves returns signed-in and stores the Token Set at 0600 in a 0700 folder") and setup's `skill-docs.test.ts` ("setup gives each Skill a docs link to the installed package's docs folder", "where a symlink cannot be made, each Skill's docs is a copy, and update replaces it with the new version's"). Guaranteed by `configDir`. [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md), [ADR 0013](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0013-sign-in-tokens-behind-a-resource.md), [ADR 0014](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0014-a-cli-ships-a-folder-of-skills.md).
