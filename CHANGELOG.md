# Changelog

What changed in each release of `agentcli`, newest first. Each change lands under `## Unreleased` as it merges, grouped under `### Added`, `### Changed`, `### Fixed` or `### Removed`. A breaking change starts with `**Breaking:**` and says what callers must change. A release turns `## Unreleased` into `## vX.Y.Z (YYYY-MM-DD)`.

## Unreleased

### Added

- The first release: a TypeScript framework for CLIs that agents write and agents call.

### Removed

- **Breaking:** `CliError.toBody()`. The framework builds the error Envelope itself; read `code`, `message`, `hint`, `details` and `exitCode` from the error instead.
