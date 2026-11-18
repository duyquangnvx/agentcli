# Changelog

What changed in each release of `agentcli`, newest first. Each change lands under `## Unreleased` as it merges, grouped under `### Added`, `### Changed`, `### Fixed` or `### Removed`. A breaking change starts with `**Breaking:**` and says what callers must change. A release turns `## Unreleased` into `## vX.Y.Z (YYYY-MM-DD)`.

## Unreleased

### Added

- `createCli({ name, packageDir, commands })` reads `version` and `agentcli.docs`, one docs folder, from the `package.json` in `packageDir`: `"agentcli": { "docs": "docs" }`. Pass `version` or `packageDir`, not both. `createCli` lists with its other issues, under `Invalid package.json:`, a `package.json` that is missing, not JSON or without a `version`, an `agentcli.docs` that is not a path, a docs folder that does not exist, one outside the package after following links, and one that `files` does not ship. It ignores every other `agentcli` field, `skills` included, whatever its shape. Every command gets `ctx.cli`: `{ name, version, packageDir, docs }`, with absolute paths, or `null` without `packageDir` or docs.
- `--schema` marks each List Command with `list: { limit }`, its declared default limit.
- `cli.schema()` is typed: it returns the exported `CliDescription`, what root `--schema` prints, with each command as the exported `CommandDescription`, instead of `unknown`.
- Root `--help` ends with `Docs: <path>` and a line per Markdown file directly in the declared docs folder, with its first heading, skipping fenced code blocks. Root `--schema` adds `docs: { path, files: [{ path, title }] }`, absent without a docs folder. Neither names the CLI's Skills.
- `ctx.fail(code, message, { hint, details, run })` returns a `CliError` to throw, with `code` typed as one of the command's declared `errors`: `throw ctx.fail("NOT_FOUND", "No todo with id 9.")`. `run: { command, input }` names a command of the CLI by its definition, with `input` typed by that command's input, and adds `Run: <command line>` to the hint: `run: { command: list, input: { all: true } }` gives `Run: todo list --all`.
- A declared code of Exit Class `usage` thrown without a hint gets the command's usage line as its hint, as the framework's usage errors do: `Usage: todo show <id> [flags]. Run "todo show --help" for flags and examples.`
- `target: "<field>"` on a `write` or `destructive` command names the input field it changes; `--schema` publishes it as `target`. It must be a required field, not nullable, an object or JSON: an optional or nullable one is a type error, and `createCli` reports every case, a `target` on a `read` command, a destructive command whose input has its own `confirm` field, and a positional naming a field the framework adds, such as `confirm` or `limit`.
- `configDir({ name }, env)` returns the CLI's config folder, `$XDG_CONFIG_HOME/<name>` when that is set and not empty, else `~/.config/<name>`, where `main` reads the env file and extension packages keep their files.

- `defineResource({ env, errors, uses, create, dispose })` defines a value commands share and must close, such as a database client, and `uses: { db }` on `defineCommand` or another resource puts it on `ctx.db`, typed from `create`. Each is created once per call, after the environment is checked and before `plan` or `run`, in dependency order, and disposed in reverse after the call ends however it ends, each within 2 s; a `dispose` that throws or hangs is logged and never changes the outcome. A resource's `env` and `errors` join each command that uses it, transitively, so `MISSING_ENV`, `ctx.env`, `ctx.fail`, help and `--schema` cover them. `fetch` in `create` only reads while `plan` runs. `createCli` rejects a `uses` key naming a Context field (`env`, `log`, `fetch`, `openFile`, `signal`, `fail`, `cli`, `page`, `resume`, `again`), an `undefined` resource from a circular import, and one Error Code with two Exit Classes. See `docs/how-to/share-a-resource.md`.
- Job Commands, for work that goes on on a server, such as a deploy. A read job is a `read` command with `output` and `job: { done(status) }`: `run` makes one check, and the framework calls it again, 1 s apart at first and doubling up to 10 s, until `done` is true or the wait ends. A write job is a `write` or `destructive` command with `job: { resume: statusCommand }` and no `output`: `apply` starts the job and returns `ctx.resume(statusInput)`, typed by the status command's input, and the call continues with the status command's checks, whose output is its own. The status command's env, Error Codes and resources join the write job's, so one scope serves both and a variable only the status command needs fails before `apply`. `createCli` reports a `resume` that is not a read job in the tree, `job` on a List Command, `job: { resume }` on a read command, a read job without `output`, a write job with `output`, and an input field named `wait`. See `docs/how-to/add-a-long-running-command.md`.
- A Job Command takes `--wait <seconds>`, an integer from 0 to 600, default 600, counted from the start of the call; `--wait 0` checks once. When the wait ends, or SIGINT or SIGTERM arrives while waiting, the call prints the latest status, exits 0 and ends stderr with `{"next":{"command":"acme deploy status d-42"}}`, the status command with its input and without `--wait`, which waits again; on a TTY it reads `still running: acme deploy status d-42`. Once a write job's `apply` returned the job, every failure, a check's, a status input that throws, a status the output cannot print or a `ctx.resume` input the status command rejects, adds `The job was started; check on it with: <status command>` to its hint (or names the status command and puts the input in `details.job` when that call cannot be rendered), and a failure that would be retryable exits 1 instead, since re-running the write would start a second job. A signal after the job started ends such a call, once its grace runs out or at the next phase, with exit 130 or 143 and a `CANCELLED` Error Line naming the status command, which `createCli` reserves as an Error Code. `--schema` marks a Job Command with `job: { resume: "<path>" }`, its own path for a read job, and root help's output contract describes both forms of `next`.
- `cli.run(argv, { clock })` takes a fake `Clock`, `{ now(), sleep(ms, signal) }`, so a Job Command's wait runs at once in a test.
- `cli.run(argv, { resources: [replace(db, fake)] })` swaps a resource for a fake, checked against `create`'s return type; a replaced resource and those only it uses are not created or disposed and need none of their variables.
- SIGINT and SIGTERM cancel a call: `main()` aborts `ctx.signal`, passed to `create`, `run`, `plan` and `apply`, and `ctx.fetch` cancels a request in flight, which fails as a missed deadline does, `UNAVAILABLE` or `UNANSWERED`. No further `create` starts, nor any later phase: a `plan` that returns after the signal never reaches `apply`, and an `apply` that starts a job after it starts no check. A call that ends within 2 s keeps its own outcome; past that, its resources are disposed and it exits 130 for SIGINT or 143 for SIGTERM. Neither case writes an Error Line, unless a write job's `apply` had started its job: then the call exits 130 or 143 with a `CANCELLED` Error Line naming the status command. A second signal exits at once. `cli.run(argv, { signal })` cancels in-process; abort with `"SIGINT"` or `"SIGTERM"` as the reason.

### Changed
- **Breaking:** `createCli` rejects an input schema that accepts keys it does not declare, `z.looseObject()`, `.passthrough()` or `.catchall()`: such a key has no flag, so an example dropped it silently and `--input` holding it failed as `UNKNOWN_FLAG`. Use `z.object()` or `z.strictObject()` and declare each field.
- A Command Line the framework renders, a dry run's call, `next`, a `run` hint or an example in help, keeps every field the caller or the example gave, a value equal to its default included; only fields they left out are omitted. It used to drop a value equal to the default captured when `createCli` ran, so with a default such as `.default(() => currentYear())` an explicit `--year 2026` could vanish from `next` and the next page read another year.
- **Breaking:** An env variable declared by two commands or resources must have one JSON Schema, not only one description: `createCli` rejects `Env variable "TOKEN" is declared with a different schema in "a"`. Export one schema and reuse it.
- The Framework Line is written before the data, and stdout only once stderr has drained or 500 ms have passed, so under `2>&1` the order is logs, the Framework Line, then the data, even when a large log fills the pipe, and a parent that never reads stderr still gets the data. Root `--help` and the README say so.
- **Breaking:** `main()` ends the process with the call's exit code once its output is written, so a `dispose` past its grace or a timer the command left cannot keep it alive. Call `main()` last in the bin; tests use `cli.run`, which never exits.

- **Breaking:** A dry run ends stderr with `{"dryRun":{"command":"todo add 'Buy milk'"}}` instead of `{"dryRun":true}`: `command` is the same call without `--dry-run`, `--fields` and `--json`, with `--input` turned into flags, to run once the changes look right. `RunResult.dryRun` is `{ command }` instead of `true`; read `r.dryRun?.command`. On a TTY, `run: <command>` follows "dry run: nothing was changed". A dry run whose call renders a word no shell argument can carry, a NUL or a lone surrogate from `--input`, fails as `INVALID_INPUT` before `plan` runs. The same check now covers lone surrogates in examples, `run` hints and `next`, and judges the rendered words, so a NUL inside an object field, written JSON-escaped, is accepted.
- **Breaking:** A `write` command must declare `output`, a type error and a `createCli` issue. `createCli` also reports a write command with `run` instead of `plan` and `apply`, and an `effect` it does not know, which used to fail only when called. Declare `output` with the schema of what `apply` returns.
- **Breaking:** `next` is `{ command, cursor? }`, written `{"next":{"command":"todo list --cursor 50","cursor":"50"}}` with `command` first, and `RunResult.next` is typed `Next` with an optional `cursor`, so a later kind of `next` can continue a call without one. A List Command's `next` always has `cursor`; narrow `next.cursor` before passing it on as a string.
- **Breaking:** `Context` takes the parsed env type as its second parameter, `Context<Errors, Env>`, and `EnvOf<typeof envSchema>` gives it. A command without `env` gets a `ctx.env` without an index signature, so reading a variable it does not declare is a type error instead of `never`. Declare the variable in `env`.
- **Breaking:** `cli.run`'s `stdin` option is a string, what `--input -` reads; it no longer takes a function. Pass the text.
- **Breaking:** `--schema` publishes each example as `{ line, argv }`, with `argv` the words after the CLI name, instead of the bare line. Read `.line` where you read the string.
- **Breaking:** A `destructive` command runs only when `--confirm` repeats its Target, the input field it declares as `target: "id"`: `todo remove 3 --confirm 3`. `--yes` is gone, and hints `--confirm`, as `--force` and `-f` do. Without `--confirm` the call fails as `CONFIRMATION_REQUIRED` before its input is checked; a value that differs from the Target, or that the Target's schema rejects, fails as `CONFIRMATION_MISMATCH`, exit 2, naming both, before the environment is read. `--confirm` is parsed by the Target's own schema, so `--confirm 03` confirms `3`, and an array Target matches in order. It always takes a value, never a switch or `--no-confirm`: a boolean Target is confirmed with `--confirm true` or `--confirm false`. `--confirm` comes only from the flag: `confirm` in `--input` fails as `UNKNOWN_FLAG`. A dry run needs no `--confirm` and its `dryRun.command` carries it. Help marks the command "(destructive)", says "Destructive: requires --confirm <id>." and shows its examples with `--dry-run`, `--schema` keeps them as authored, and a `ctx.fail` `run` naming it renders with `--dry-run`. Authors add `target` to every destructive command; callers replace `--yes` with `--confirm <Target>`, or take the call from a dry run.
- **Breaking:** `CliError` has no `exitCode` option. A `CliError` takes its Exit Class, and so `retryable`, from the running command's `errors` declaration of its code, wherever it is thrown. A code the command does not declare fails as `INTERNAL`, exit 1, with a message and hint naming the code. Authors declare every code they throw and drop `exitCode`.
- **Breaking:** `RunResult.data` is `unknown` instead of `any`. Tests compare it with `toEqual` or narrow it before reading a field.
- `createCli` rejects an example whose Command Line parses back to a different input, such as an empty array that comes back missing, not only one that parses back to invalid input.
- **Breaking:** `createCli` rejects a command or group name that is not a lowercase kebab-case word, such as `"a b"` or `Go`, and an input field that is not camelCase, such as `"foo-bar"` or `APIKey`, whose flag could collide with another field's. Authors rename them.
- **Breaking:** `--version` prints the version alone, as one JSON string piped (`"1.2.3"`) and bare on a TTY, instead of `{ name, version }`. It is taken only with no command, `todo --version`, or after a group's path, `todo issue --version`: `todo list --version` and `todo --version list` fail as `UNKNOWN_FLAG`.
- Help describes `--input` as "Whole input as JSON from @file or - (stdin)", and the hints of `--input` errors name `--input @file.json` and `--input -`, never inline JSON, which breaks under shell quoting. Inline JSON still parses.
- An `UNKNOWN_COMMAND` message names the CLI: `Unknown command "todo lst".`, not `Unknown command "lst".`.
- Data JSON cannot hold, such as a `bigint` or a cyclic object, fails as `OUTPUT_INVALID`, exit 1, with an Error Line, and an error whose `details` JSON cannot hold still prints its Error Line, without `details`. Both used to make the call crash.

### Fixed
- A write to a closed stdout or stderr, as under `| head`, is dropped silently, and the call exits with its own code instead of crashing with `EPIPE`.

- **Breaking:** `ctx.fetch` no longer follows a redirect answering a POST or PATCH. The 3xx comes back to the command with its `Location` header, since following it could resend a write, or turn a failure on the next hop into a retryable `UNAVAILABLE` after the write was applied. Other methods still follow redirects. A command that relied on following one reads `Location` itself: after a 303, fetch it with a GET.
- `ctx.fetch` judges a 429, 503 or other 5xx from its status and headers, without reading its body, so a body that stalls or drops no longer turns a 429 or 503 into `UNANSWERED` and loses `details.retryAt`.
- A server certificate or TLS handshake that fails, which happens before the request is written, fails as `CONNECTION_NOT_SECURE`, exit 1, with a hint saying nothing was sent. A POST or PATCH used to fail as `UNANSWERED`, "may have taken effect".
- A `Retry-After` that names no valid time, such as a number of seconds past the year 275760, is ignored: the call fails as `UNAVAILABLE` without `details.retryAt`, instead of as `INTERNAL`.
- The `Response` `ctx.fetch` returns keeps the final `url`, `redirected` and `type`, also through `clone()`, so `new URL(path, response.url)` resolves against the URL that answered. They used to be `""`, `false` and `"default"`.
- A request `ctx.fetch` cannot send, such as one to a URL holding a user and password, fails as `INTERNAL` with `<METHOD> <origin><path> could not be sent.` Its message used to be the `fetch` error's, which quoted the whole URL, credentials and query included.
- A nullable string field, `z.string().nullable()`, is a string flag: `--name 123`, `--name false` and `--name null` pass the text as given, and help shows `<string>`. It used to be a JSON flag, so the first two failed as `INVALID_INPUT` and `--name null` set null. Pass null through `--input`.
- A write to a closed stdout or stderr is dropped silently, and the call exits with its own code: `todo list | head -c 10` used to print a `write EPIPE` stack and exit 1. A failure keeps its Exit Class, so `set -o pipefail` still sees it.

### Removed

- **Breaking:** The `@duyquangnvx/agentcli/setup` entry, with `globalSetup`: the package has no subpath exports. `setup` and `update` move to a sibling package; a CLI that imports `@duyquangnvx/agentcli/setup` stays on v0.1.3 until that package ships.
- **Breaking:** The package no longer ships the `agent-friendly-cli` skill under `.agents/skills/`. Read it from the [agentcli repo](https://github.com/duyquangnvx/agentcli/tree/main/.agents/skills/agent-friendly-cli) instead of `node_modules`.
- **Breaking:** `UsageError`. Declare the code in `errors` with `exit: "usage"` and throw it with `ctx.fail` or `CliError`.
- **Breaking:** The `ExitCode` export. A command states each code's Exit Class by name in `errors`; tests compare `exitCode` with the number.

## v0.1.3 (2026-11-16)

### Fixed

- A field whose schema is a union of strings, such as `z.union([z.iso.date(), z.literal("none")])`, is a string flag: it takes a bare value, `--due 2026-12-01`, help shows `<string>`, and examples render it unquoted. It used to be a JSON flag, shown as `--due <json>` with `--due '"2026-12-01"'` in examples. The same holds for a union of numbers or of booleans.

## v0.1.2 (2026-11-16)

### Added

- `setup` and `update` from `globalSetup` fail as `PACKAGE_NOT_FOUND`, naming the package and the registry in `details`, when the registry has no such package, instead of `NPM_FAILED`. A dependency the registry lacks during the install stays `NPM_FAILED`, with npm's stderr.

### Fixed

- `setup` and `update` find the npm global prefix when its path holds a UUID, which npm 12 redacts in what it prints. `setup` failed there as `SKILL_MISSING` and `update` as `NOT_GLOBAL_INSTALL`.

## v0.1.1 (2026-11-16)

### Added

- `globalSetup` takes a `registry` option: where `setup`, `update` and the Setup Line install from, when that is not the `publishConfig.registry` the package publishes to.

## v0.1.0 (2026-11-16)

### Added

- The first release, as `@duyquangnvx/agentcli` on npm: a TypeScript framework for CLIs that agents write and agents call.
- An unexpected error writes its stack to stderr, before the Error Line.
- `CliError` takes a `cause` option.
- A command declares the environment variables it reads as an `env` Zod object. They are checked before the command runs: a missing one fails with usage error `MISSING_ENV`, a malformed one with `ENV_INVALID`. Command help, root help and each command in `--schema` show them. `createCli` requires each variable to have a `.describe()`, an UPPER_SNAKE name, a type a string can satisfy, and one description across commands.
- A command declares its Error Codes as `errors`, each with its Exit Class name and a description: `{ NOT_FOUND: { exit: "notFound", description: "…" } }`. `--schema` publishes them per command as `errors: { CODE: { exitCode, description } }`, and command help lists them under `Errors:`. `createCli` requires each code to be UPPER_SNAKE and described.
- Root `--schema` publishes every Error Code the framework throws, such as `UNKNOWN_FLAG` and `INTERNAL`, as `errors` in the same shape as a command's. `createCli` rejects a command that declares one of them.
- `list: { limit }` on a `read` command whose `output` is a `z.array(...)` makes a List Command: the framework adds `--limit` (default `limit`, at least 1) and `--cursor` to its input, and a result longer than `--limit` fails as `OUTPUT_INVALID`. `list` on a write command or a non-array output is a type error, and `createCli` reports it, along with a declared `limit` that is not an integer of at least 1 and a List Command whose own input declares `limit` or `cursor`.
- A `File` in the data or the changes prints on stdout as `{"name","size","type"}` and a `Blob` as `{"size","type"}`, at any depth, instead of `{}`, so `--dry-run` of an upload shows the file. `cli.run(...)` still returns the `File` in `data`.
- The package ships its how-to guides under `docs/how-to/`, starting with `add-a-command.md`, and the `agent-friendly-cli` skill under `.agents/skills/`, so an agent reads the docs of the version it installed.
- `cli help` and `cli help <path…>` print the same help as `cli --help` and `cli <path…> --help`, and root help mentions them. Only the first name reads as the alias. A CLI whose tree has its own top-level `help` command keeps it, and the alias is off.
- `agentcli/setup` exports `globalSetup({ packageDir, skill })`, which returns `setup` and `update` commands and the Setup Line, `npx -y <registry flag> <name>@latest setup`. `update` upgrades an npm global install of the CLI to its latest version with the npm beside the running Node, recopies its skill to `~/.agents/skills/<skill>` if it was there, and changes nothing when already on or ahead of the latest version. It fails as `NOT_GLOBAL_INSTALL` from anything but an npm global install, `NPM_FAILED` when npm exits non-zero, `SKILL_MISSING` when the installed package lacks its skill, leaving the skill on the machine untouched, and `WRITE_DENIED` when the filesystem refuses access. See [ADR 0009](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0009-setup-installs-with-the-npm-beside-node.md).
- `setup` from `globalSetup` installs the latest version of the CLI globally, even over the same version, and copies its skill from the installed package to `~/.agents/skills/<skill>`, with a relative symlink to it in `~/.claude/skills/`, or a copy where a symlink fails. It runs from `npx`, a global install or a linked dev build, and its help shows the Setup Line as the first example. The guide [Ship a CLI](docs/how-to/ship-a-cli.md) covers both commands.

### Changed

- **Breaking:** A flag of an array field splits its value on commas and trims each item: `--tags home,food` gives `["home","food"]`, where it used to give one item. A caller passes an item holding a comma as a JSON array, `--tags '["a,b"]'`. Positional values and `--input` are not split. See [ADR 0008](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0008-commas-split-array-flags.md).
- **Breaking:** In JSON mode a successful call prints its data alone as one JSON value on stdout, `null` when there is none, instead of `{"ok":true,"data":…}`. A truncated result ends stderr with `{"next":{input,command}}`, a dry run with `{"dryRun":true}`. Callers read data straight from stdout, and `next` and `dryRun` from the last line of stderr; `cli.run(...)` returns `data`, `next` and `dryRun` instead of `envelope`.
- **Breaking:** In JSON mode a failed call prints nothing on stdout and writes its Error Line, `{"error":{code,message,hint,details,retryable}}`, as the last line of stderr, after any log line or stack. Callers read errors from the last line of stderr when the exit code is not 0; `cli.run(...)` returns it as `error` instead of `envelope.error`.
- **Breaking:** A List Command returns `ctx.page(items, cursor)` when more items remain, and `next` is `{cursor, command}`, the same call as typed, keeping `--fields` and an explicit `--json`, with `--cursor` set. `ctx.truncated`, `Truncated`, `ReadContext` and `next.input` are gone: authors declare `list: { limit }` and return `ctx.page`, and callers read `next.cursor` or run `next.command`.
- **Breaking:** `createCli` rejects an input field named like a credential, such as `password` or `apiKey`. Authors read it from the command's `env` instead.
- **Breaking:** `createCli` throws when a command definition has an issue `cli.lint()` used to report, listing every issue in one error. Authors fix the listed commands.
- **Breaking:** `examples` is required and must hold at least one example. Authors add an example to every command.
- **Breaking:** A short flag such as `-v` is an `UNKNOWN_FLAG` error instead of a positional value. Callers pass a value that starts with a dash after `--`.
- **Breaking:** `--fields` naming a path outside the command's `output` schema fails with `UNKNOWN_FIELD` before the command runs, instead of returning `{}`. Callers fix the path from the valid ones the hint lists.
- A usage error without its own hint shows the command's usage line in the hint.
- **Breaking:** A switch, the command's own or global, including `-h`, followed by the argument `true` or `false` fails as `UNEXPECTED_ARGUMENT` with a hint naming the switch's forms, instead of the word becoming a positional value. Callers write `--all=false` or `--no-all`, and put a positional that is literally `true` or `false` before the switch or after `--`.
- Command help names `--fields` and points to the root help for the output format and exit codes.
- An unknown flag that is a common synonym hints the flag it meant: `--output`, `--format` and `-o` hint `--json`; `--force`, `-f` and `--confirm` hint `--yes` on a destructive command; `--per-page`, `--page-size`, `--max`, `--count` and `-n` hint `--limit` on a List Command. A close spelling match is named before it.
- A line a command logs after its call has ended, such as from a task it left running, is dropped, so the framework's own line stays last on stderr.
- A request from `plan` with a method that is not safe, such as POST, fails as `UNSAFE_METHOD_IN_PLAN` instead of `INTERNAL`, and root `--schema` lists the code.

### Fixed

- `--input @file` says why the file could not be read instead of always reporting "not found".
- A List Command's examples may set `limit` and `cursor`, which `createCli` already accepted but `defineCommand` rejected as a type error. Help renders them, e.g. `todo list --limit 10`.

### Removed

- **Breaking:** The `Envelope` and `SuccessExtras` types. Read `RunResult`'s `data`, `next` and `dryRun` instead.
- **Breaking:** `env` on `createCli` and the top-level `env` map in root `--schema`. Declare `env` on each command that reads a variable; `ctx.env` holds only the declared variables, parsed.
- **Breaking:** `cli.lint()` and the `LintIssue` type.
- **Breaking:** `CliError.toBody()`. The framework builds the Error Line itself; read `code`, `message`, `hint`, `details` and `exitCode` from the error instead.
