# 01: A command declares its Error Codes

Status: resolved

**What to build:** Optional `errors` on `defineCommand`, each code with its Exit Class name and a description, published in `--schema` with the exit code number and listed in command help. `createCli` reports a code that is not UPPER_SNAKE or has no description. The example's `done` and `remove` declare `NOT_FOUND`. See `../spec.md`.

**Blocked by:** None

- [x] `--schema` for a command with `errors` shows `errors: { CODE: { exitCode, description } }`; a command without `errors` shows no `errors` key
- [x] Command help has an `Errors:` section listing code, exit code and description
- [x] `exit: "ok"` and an unknown exit name are type errors (a `@ts-expect-error` test)
- [x] A lower-case code and an empty description are `createCli` issues
- [x] `todo done --schema` lists `NOT_FOUND` with exit code 3
- [x] An `### Added` line under `## Unreleased` in CHANGELOG.md, and README's discovery row mentions error codes
