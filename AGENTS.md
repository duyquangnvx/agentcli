# Agent instructions

## Project status

Greenfield with no deployments or users: change code directly. Breaking changes are welcome; no feature flags, shims, or backward compatibility.

## Commands

- The repo is a pnpm workspace: the one published package `@duyquangnvx/agentcli` in `packages/agentcli`, whose main entry is the kernel and whose subpaths `/setup`, `/auth` and `/testkit` (`checkConformance`) live in `src/setup/`, `src/auth/` and `src/testkit/`, the example CLIs in `examples/todo` and `examples/github`, and the private eval in `packages/eval`, which `pnpm eval run --dry-run` plans without spending quota. Lint, typecheck and tests run from the root.
- `pnpm check` runs every check, even after one fails: format, typecheck, lint, canaries, Knip, tests, publint and `test:pack`, which installs the packed tarball in a scratch project and imports each entry. Its last line is the verdict, `RESULT: PASS` or `RESULT: FAIL (<failed checks>)`; it must pass before work is done. `pnpm check:fast` runs typecheck and lint for a quick pass while working.
- The pre-commit hook refuses partially staged files, then formats and lints the staged ones and runs typecheck and `pnpm test:hook`. CI, in `.github/workflows/check.yml`, runs `pnpm check` on Linux and macOS and a subset on Windows, where the suites that spawn real processes cannot run. Nothing in `pnpm check` runs the real eval.
- `pnpm exec vitest run <path/to/file>.test.ts -t "<name>"` runs one test. `pnpm fix` formats and applies lint fixes.
- `pnpm lint` fails only on violations over `lint-baseline.json`, which holds the comments written before `local/no-comments`, and on a baseline higher than the code: after removing a violation, run `pnpm lint:baseline` so the baseline shrinks with it. A comment forced by a dependency, platform or protocol goes in `lint/allowed-comments.json` with its reason.
- An invariant that must hold for every input gets a fast-check property test in a `*.property.test.ts` beside the suite it belongs to, as `command-line.property.test.ts` and `env.property.test.ts` show.
- The repo's own lint rules live in `lint/rules/`, each beside its `RuleTester` test; a lesson a check can hold goes there. Each rule in `.oxlintrc.json` has a file in `lint/canary/` that breaks it, named `<plugin>.<rule>.ts`, and `pnpm canaries` fails when a rule stops firing on its canary; a new rule gets its canary in the same change.
- Relative imports end in `.ts`. `pnpm build` runs tsdown, which bundles the four entries into `packages/agentcli/dist/` and rewrites `package.json`'s `exports` from `tsdown.config.ts`. Tests, typecheck and the examples resolve the package through its `source` export condition, so they need no build.
- A change a caller or author notices gets a line under `## Unreleased` in `CHANGELOG.md`, following the rules at its top.

## Coding standards

Follow [CODING_STANDARDS.md](CODING_STANDARDS.md).

## Autonomy

A: The user approves the spec and every merge.

## Verify

- `TODO_FILE=<scratch>/todos.json pnpm example <command> [flags]` runs the example CLI in `examples/todo` on the kernel's source. Piped, it prints the data as JSON on stdout. `TODO_FILE` is the commands' declared `env`; a scratch one keeps runs out of the repo and wins over the env file in `$XDG_CONFIG_HOME/todo/` or `~/.config/todo/`. Add `--help` or `--schema` to see help or JSON Schema.
- `XDG_CONFIG_HOME=<scratch> pnpm example:github <command> [flags]` runs `gh-agent`, the example CLI in `examples/github` that signs in to GitHub, on the kernel's and auth's source; a scratch config folder keeps its token store out of `~/.config/gh-agent/`. Its GitHub App client ID, `GITHUB_APP_CLIENT_ID` in `examples/github/github.ts`, is the Maintainer's real App, so `auth login` reaches GitHub; offline, only `--help`, `--schema`, `--dry-run`, `auth status` and calls that fail `AUTH_REQUIRED` work. `examples/github/test/` runs everything against a fake GitHub.
- `await cli.run(argv, options)` runs a CLI in-process and returns `{ exitCode, stdout, stderr, data, error }`. Its options are the call's surroundings: `env` (default empty), `envFile` (unset, none is read), `stdin` for `--input -`, and `isTTY: true` for the text a person reads. `examples/todo/test/todo.test.ts` shows it.
- `pnpm test:pack` proves the published package installs, type-checks and runs as a dependency through each entry. `pnpm pack --dry-run` in `packages/agentcli` lists the files it ships; the release adds the root `CHANGELOG.md` to the tarball.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage roles, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Repo skills

`agent-friendly-cli` lives in `.agents/skills/`, and `.claude/skills/` links to it. It is the yardstick each agentcli feature must serve.

<!-- BEGIN:@duyquangnvx/release -->
## Release

This repo releases with `@duyquangnvx/release`. Each release rewrites this section, so edit outside its markers only.

- Log each change a user of the package would notice under `## Unreleased` in `CHANGELOG.md`, in the format its opening paragraph states. A refactor or a test-only change gets no entry.
- A release that changes a skill on a Skill Hub names the skill's update line in its `CHANGELOG.md` section, under `### Upgrade from` where the format has one.
- To release, bump `version` in `package.json`, run `pnpm release`, and follow what it prints. A rerun finishes a run that stopped; `--dry-run` changes nothing.
- Only the user can approve a Device Approval on a Skill Hub, or release to npmjs.org (it needs their own terminal): hand them the link and code the run prints, or ask them to run it.
- Setup, options, lockstep, registries and Skill Hubs: the installed [README.md](node_modules/@duyquangnvx/release/README.md). After bumping `@duyquangnvx/release`, its [CHANGELOG.md](node_modules/@duyquangnvx/release/CHANGELOG.md) says what `scripts/release.ts` must change.
<!-- END:@duyquangnvx/release -->
