# Agent instructions

TypeScript framework for CLIs that agents write and agents call.

## Project status

Greenfield with no deployments or users: change code directly. Breaking changes are welcome; no feature flags, shims, or backward compatibility.

## Layout

- `packages/agentcli` is the one published package, `@duyquangnvx/agentcli`: its main entry is the kernel, and its subpaths `/setup`, `/auth`, `/http` (the API Client) and `/testkit` (`checkConformance`) live in `src/setup/`, `src/auth/`, `src/http/` and `src/testkit/`. `pnpm build` bundles them into `dist/` with tsdown, which rewrites `package.json`'s `exports` from `tsdown.config.ts`. Tests, typecheck and the examples resolve the package through its `source` export condition, so they need no build.
- `examples/todo` and `examples/github` are example CLIs built on the package; see `## Verify`.
- `packages/eval` is the private eval. `pnpm eval run --dry-run` plans a run without spending quota; nothing in `pnpm check` runs the real eval.

## Commands

Run from the root.

- `pnpm check` runs every check, even after one fails, and ends on `RESULT: PASS` or `RESULT: FAIL (<failed checks>)`; it must pass before work is done. `pnpm check:fast` runs typecheck and lint for a quick pass while working.
- `pnpm exec vitest run <path/to/file>.test.ts -t "<name>"` runs one test. `pnpm fix` formats and applies lint fixes.
- The tests need a POSIX `sh` on PATH, and stop before the first one without it. On Windows, run from Git Bash or add `C:\Program Files\Git\usr\bin` to PATH.
- CI runs `pnpm check` on Linux and Windows for every pull request, and `check-package`, the check shared through duyquangnvx/workflows that runs publint and attw on the packed tarball. Before merging a Version PR, `gh workflow run check.yml --ref <branch>` also runs it on macOS. On Windows, the `eval-runs` project is left out and the suites that call `checkConformance` skip, since the eval and the testkit are POSIX-only.

## Conventions

- agentcli follows industry standards and common patterns (POSIX, RFCs, `fetch`/undici behaviour, what `gh`, `npm` and `git` do), never a ZingPlay-specific stack.

- `pnpm lint` fails only on violations over `lint-baseline.json`, which holds the comments written before `local/no-comments`, and on a baseline higher than the code: after removing a violation, run `pnpm lint:baseline` so the baseline shrinks with it. A comment forced by a dependency, platform or protocol goes in `lint/allowed-comments.json` with its reason.
- A lesson a check can hold becomes a rule in `lint/rules/`, beside its `RuleTester` test, with a canary in `lint/canary/` named `<plugin>.<rule>.ts` that breaks it; `pnpm canaries` fails when a rule stops firing on its canary.
- An invariant that must hold for every input gets a fast-check property test in a `*.property.test.ts` beside the suite it belongs to, as `command-line.property.test.ts` and `env.property.test.ts` show.

## Coding standards

Follow [CODING_STANDARDS.md](CODING_STANDARDS.md).

## Autonomy

A: The user approves the spec and every merge.

## Verify

- `TODO_FILE=<scratch>/todos.json pnpm example <command> [flags]` runs the example CLI in `examples/todo` on the kernel's source. Piped, it prints the data as JSON on stdout. `TODO_FILE` is the commands' declared `env`; a scratch one keeps runs out of the repo and wins over the env file in `$XDG_CONFIG_HOME/todo/` or `~/.config/todo/`. Add `--help` or `--schema` to see help or JSON Schema.
- `XDG_CONFIG_HOME=<scratch> AGENTCLI_TOKEN_STORE=file pnpm example:github <command> [flags]` runs `gh-agent`, the example CLI in `examples/github` that signs in to GitHub, on the kernel's and auth's source; a scratch config folder, given as an absolute path since a relative `XDG_CONFIG_HOME` is ignored, keeps its token store out of `~/.config/gh-agent/`, and `AGENTCLI_TOKEN_STORE=file` keeps a real `auth login`'s refresh token out of the OS credential store. Its GitHub App client ID, `GITHUB_APP_CLIENT_ID` in `examples/github/src/github.ts`, is the Maintainer's real App, so `auth login` reaches GitHub; offline, only `--help`, `--schema`, `auth status` and calls that fail `AUTH_REQUIRED` work; a `--dry-run` of `api post|patch|put|delete` needs a sign-in too, as a Dry Run checks it (ADR 0037). `examples/github/test/` runs everything against a fake GitHub.
- `await cli.run(argv, options)` runs a CLI in-process and returns `{ exitCode, stdout, stderr, data, error }`. Its options are the call's surroundings: `env` (default empty), `envFile` (unset, none is read), `stdin` for `--input -`, `cwd` (default `process.cwd()`) for where Output Files go, `isTTY: true` for the text a person reads, and `columns` for the width help wraps at there. `examples/todo/test/todo.test.ts` shows it.
- `pnpm test:pack` installs the packed tarball in a scratch project, then type-checks and imports each entry. `pnpm pack --dry-run` in `packages/agentcli` lists the files it ships; it ships `CHANGELOG.md` from there, which Changesets writes on release.

## Agent skills

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Issues

Issues opened under `.scratch/` before the move to the Issue hub stay there until done.

## Repo skills

`agent-friendly-cli` lives in `.agents/skills/`, and `.claude/skills/` links to it. It is the yardstick each agentcli feature must serve.

## Release

agentcli releases from CI with Changesets through [duyquangnvx/workflows](https://github.com/duyquangnvx/workflows#readme), whose Conventions say what a Changeset holds and how a release, a Maintenance release and a Prerelease run.

- Each change a user of the package would notice comes with a Changeset, a file `.changeset/<name>.md` naming `"@duyquangnvx/agentcli"` with `minor` for an addition or a change and `patch` for a fix; its text is the CHANGELOG entry, in the style of `packages/agentcli/CHANGELOG.md`. A refactor or a test-only change gets none.
- Releases are tagged `@duyquangnvx/agentcli@X.Y.Z`, as Changesets tags a package in a workspace; the tags up to `v0.17.0` stay.
- Merging to `main` keeps a Version PR open; merging that PR publishes to npmjs.org once the user approves the `release` Environment. Never merge it or approve it yourself.
