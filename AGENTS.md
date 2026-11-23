# Agent instructions

## Project status

Greenfield with no deployments or users: change code directly. Breaking changes are welcome; no feature flags, shims, or backward compatibility.

## Commands

- The repo is a pnpm workspace: the one published package `@duyquangnvx/agentcli` in `packages/agentcli`, whose main entry is the kernel and whose subpaths `/setup`, `/auth` and `/testkit` (`checkConformance`) live in `src/setup/`, `src/auth/` and `src/testkit/`, the example CLIs in `examples/todo` and `examples/github`, and the private eval in `packages/eval`, which `pnpm eval run --dry-run` plans without spending quota. Lint, typecheck and tests run from the root.
- `pnpm check` runs lint, typecheck, tests, then `test:pack`, which installs the packed tarball in a scratch project and imports each entry. The pre-commit hook runs all but `test:pack` and the suites that spawn real processes: the testkit's `packages/agentcli/test/testkit/`, `examples/todo/test/conformance.test.ts`, `examples/github/test/conformance.test.ts` and `packages/agentcli/test/auth/conformance.test.ts`, and the eval's fake-`claude` runs, `packages/eval/test/runs.test.ts`, `packages/eval/test/probe.test.ts` and `packages/eval/test/suite.test.ts`, and its git worktree suites, `packages/eval/test/refs.test.ts` and `packages/eval/test/worktrees.test.ts`. Nothing in `pnpm check` runs the real eval.
- `pnpm exec vitest run <path/to/file>.test.ts -t "<name>"` runs one test.
- Relative imports end in `.ts`. A subpath imports the kernel only through `../index.ts`, which Biome enforces. `pnpm build` runs tsdown, which bundles the four entries into `packages/agentcli/dist/` and rewrites `package.json`'s `exports` from `tsdown.config.ts`, so edit the entries there, not in `package.json`. Tests, typecheck and the examples resolve the package through its `source` export condition, so they need no build.
- A change a caller or author notices gets a line under `## Unreleased` in `CHANGELOG.md`, following the rules at its top.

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
