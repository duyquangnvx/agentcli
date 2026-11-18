# Changelog

What changed in each release of `agentcli`, newest first. Each change lands under `## Unreleased` as it merges, grouped under `### Added`, `### Changed`, `### Fixed` or `### Removed`. A breaking change starts with `**Breaking:**` and says what callers must change. A release turns `## Unreleased` into `## vX.Y.Z (YYYY-MM-DD)`.

## Unreleased

### Added

- `createCli({ name, packageDir, commands })` reads `version` and the `agentcli` field from the `package.json` in `packageDir`: `"agentcli": { "skills": ["skills/acme"], "docs": "docs" }`, a list of Skill folders and one docs folder, both optional. Pass `version` or `packageDir`, not both. `createCli` fails on an `agentcli` field of the wrong shape, a Skill folder without `SKILL.md`, two Skills with one base name, a Skill holding its own `docs` folder, and a declared path that `files` does not ship. Every command gets `ctx.cli`: `{ name, version, packageDir, skills: [{ name, path }], docs }`.
- `agentcli/testkit` exports `checkConformance({ command, env?, cwd? })`, which spawns the CLI's binary and checks its output against the agentcli contract: a success prints one JSON value on stdout (`stdout-json`), a failure prints nothing on stdout and ends stderr with an Error Line whose code's Exit Class is the exit code (`error-line`), nothing prints an ANSI escape when piped (`no-ansi`), and every call ends within 10 s (`deadline`). It runs each example from `--schema`, `write` and `destructive` ones only with `--dry-run`, in a temporary folder with only `PATH`, `HOME` and `XDG_CONFIG_HOME` from the environment plus `env`, and returns `{ ran, failures }`.
- `checkConformance` checks that `--help` exits 0 and prints help (`help`), that an unknown command and an unknown flag exit 2 (`usage-exit`), and that every example ends within 10 s with stdin an open pipe nobody writes (`stdin-closed`). A binary whose `--schema` is not agentcli-shaped gets only `help` and `usage-exit`.
- `checkConformance` runs `pipe-closed`: each `read` example, with the reader's end of its stdout closed before it writes, prints no stack and exits with the code it has with both pipes open, and exits with that code with stderr closed the same way.
- `checkConformance` fails an example that ends in a framework failure-class code, `INTERNAL`, `OUTPUT_INVALID` or `UNSAFE_METHOD_IN_PLAN` (`internal-error`), and a failure whose code is missing from the command's `errors` and the framework's codes in `--schema` (`undeclared-code`).
- `checkConformance` runs a List Command's first example with `--limit 1` and fails `list-limit` when it returns more than one item or its `next.command` names no command in `--schema`. It runs each `destructive` example with no confirmation flag, without `env` and in the temporary folder, and fails `destructive-guard` unless it exits 2 with `CONFIRMATION_REQUIRED`.
- `--schema` marks each List Command with `list: { limit }`, its declared default limit.
- Root `--help` ends with `Docs: <path>` and a line per Markdown file directly in the declared docs folder, with its first heading. Root `--schema` adds `docs: { path, files: [{ path, title }] }`, absent without a docs folder, and `skills: [{ name, path }]`. `createCli` fails when the declared docs folder does not exist.
- `setup` and `update` fail as `SKILL_CONFLICT` (Exit Class `failure`, in `SETUP_ERRORS`) when a Skill's copy or link path they would write exists and `skills.json` does not record it, before installing anything. `details.path` names the path; the hint says to remove it if it is an older copy of the Skill, then re-run `<cli> setup`.
- `setup` and `update` fail as `RECORD_INVALID` (Exit Class `failure`, in `SETUP_ERRORS`) when `skills.json` is not valid JSON of the record's shape, instead of `INTERNAL`. `details.path` names the file; the hint says to remove it and the Skill folders it lists, then re-run `<cli> setup`. Root `--help` no longer fails on such a file: it shows `Skills record at <path> is invalid; run <cli> setup` where it would name stale Skills.
- `setup` and `update` give each installed Skill `docs`, a relative symlink to the installed package's declared docs folder, or a copy where a link cannot be made, which each sync recopies; a `SKILL.md` can link `docs/deploy.md`. A Skill's recorded `hash` leaves out `docs`, so the link or copy never makes a sync keep a Skill as changed.

### Changed

- **Breaking:** `globalSetup()` takes no `packageDir` or `skill`, and no longer returns `setupLine`. `setup` and `update` read the package from `createCli`'s `packageDir` and fail as `INTERNAL` without it; declare Skills in `package.json` `agentcli.skills`. Build the Setup Line with `setupLineOf(packageDir, { registry? })` from `agentcli/setup`. `setup --help` no longer shows the Setup Line; `update`'s `NOT_GLOBAL_INSTALL` hint still does. A machine set up before should remove `~/.agents/skills/<name>`, then re-run `<cli> setup`, so the Skill is recorded.
- **Breaking:** `setup` installs every declared Skill, copied to `~/.agents/skills/<name>` and linked in each `links` folder, and records the installed version and the paths it wrote in `skills.json` in the CLI's config folder (`$XDG_CONFIG_HOME/<cli>`, else `~/.config/<cli>`). Its data and `--dry-run` list them under `skills`: read `skills` where you read `skill`.
- **Breaking:** `setup` and `update` run one sync against `skills.json`: they install declared Skills it does not record, replace recorded ones, and remove recorded ones the installed version no longer declares, links included. Their data and `--dry-run` list `skills: { add, replace, remove }`, and the data adds `kept`, the recorded paths left because they changed since install. `setup --dry-run` and `update --dry-run` read the latest version's Skills from the registry when the running version is older. `update` without `skills.json` installs the CLI and touches no Skill folder; after an `npm i -g` it syncs with nothing to install, and root `--help` of the global install shows `Skills from v<recorded>; run <cli> update` until it does. `skills.json` adds `packageDir` and each Skill's `hash`: a machine with an older one should remove it with the Skill folders it lists, then re-run `<cli> setup`.
- `setup` and `update` read an optional `CLAUDE_CONFIG_DIR`: without a `links` option, each Skill is linked in `$CLAUDE_CONFIG_DIR/skills` when it is set, else in `~/.claude/skills`.
- **Breaking:** `--schema` publishes each example as `{ line, argv }`, with `argv` the words after the CLI name, instead of the bare line. Read `.line` where you read the string.
- A `destructive` command's examples, in help and `--schema`, no longer end in `--yes`: `todo remove 3`, not `todo remove 3 --yes`. Running one still fails with `CONFIRMATION_REQUIRED` until you add `--yes`.

### Fixed

- A write to a closed stdout or stderr is dropped silently, and the call exits with its own code: `todo list | head -c 10` used to print a `write EPIPE` stack and exit 1. A failure keeps its Exit Class, so `set -o pipefail` still sees it.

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
