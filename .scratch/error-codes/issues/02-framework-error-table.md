# 02: One table of the framework's Error Codes

Status: ready-for-agent

**What to build:** Every code the framework throws lives in one table in `errors.ts` with its Exit Class and description, and every throw site takes its exit code from it. Root `--schema` publishes the table as `errors`. `createCli` reports a command that declares a code from the table. See `../spec.md`.

**Blocked by:** 01

- [ ] Root `--schema` has `errors` listing every framework code with `exitCode` and `description`, in the shape a command's `errors` uses
- [ ] A throw site cannot name a code missing from the table (a type error), and its exit code comes from the table
- [ ] Every framework code that tests already provoke keeps its exit code
- [ ] A command declaring `INTERNAL` or `UNKNOWN_FLAG` is a `createCli` issue
- [ ] An `### Added` line under `## Unreleased` in CHANGELOG.md
