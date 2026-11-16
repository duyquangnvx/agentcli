# Agent instructions

## Project status

Greenfield with no deployments or users: change code directly. Breaking changes are welcome; no feature flags, shims, or backward compatibility.

## Commands

- `pnpm check` runs lint, typecheck, tests, then `test:pack`, which installs the packed tarball in a scratch project and runs it. The pre-commit hook runs all but `test:pack`.
- `pnpm exec vitest run test/<file>.test.ts -t "<name>"` runs one test.
- Relative imports end in `.ts`; `pnpm build` rewrites them to `.js` in `dist/`.
- A change a caller or author notices gets a line under `## Unreleased` in `CHANGELOG.md`, following the rules at its top.

## Autonomy

A: The user approves the spec and every merge.

## Verify

- `TODO_FILE=<scratch>/todos.json pnpm example <command> [flags]` runs the example CLI in `example/` on the framework source. Piped, it prints the data as JSON on stdout; add `--help`, `--schema` or `--dry-run` to see help, JSON Schema or a plan. A scratch `TODO_FILE` keeps runs out of the repo.
- `await cli.run(argv, { env, stdin, fetch })` runs a CLI in-process and returns `{ exitCode, stdout, stderr, data, error, next, dryRun }`; `fetch` fakes the server. `test/cli.test.ts` shows it.
- `pnpm test:pack` proves the published package installs, type-checks and runs as a dependency. `pnpm pack --dry-run` lists the files it ships.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage roles, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Repo skills

`agent-friendly-cli` lives in `.agents/skills/`, and `.claude/skills/` links to it. It is the yardstick each agentcli feature must serve.
