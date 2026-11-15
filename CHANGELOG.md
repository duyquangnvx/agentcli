# Changelog

What changed in each release of `agentcli`, newest first. Each change lands under `## Unreleased` as it merges, grouped under `### Added`, `### Changed`, `### Fixed` or `### Removed`. A breaking change starts with `**Breaking:**` and says what callers must change. A release turns `## Unreleased` into `## vX.Y.Z (YYYY-MM-DD)`.

## Unreleased

### Added

- The first release: a TypeScript framework for CLIs that agents write and agents call.
- `cli.lint()` reports an optional positional listed before a required one, and a positional listed twice.
- An unexpected error writes its stack to stderr; the Envelope is unchanged.
- `CliError` takes a `cause` option.

### Changed

- **Breaking:** A short flag such as `-v` is an `UNKNOWN_FLAG` error instead of a positional value. Callers pass a value that starts with a dash after `--`.
- **Breaking:** `--fields` naming a path outside the command's `output` schema fails with `UNKNOWN_FIELD` before the command runs, instead of returning `{}`. Callers fix the path from the valid ones the hint lists.
- A usage error without its own hint shows the command's usage line in the hint.
- Command help names `--fields` and points to the root help for the output format and exit codes.

### Fixed

- `--input @file` says why the file could not be read instead of always reporting "not found".

### Removed

- **Breaking:** `CliError.toBody()`. The framework builds the error Envelope itself; read `code`, `message`, `hint`, `details` and `exitCode` from the error instead.
