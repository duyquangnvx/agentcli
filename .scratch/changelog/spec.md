# Changelog

Status: ready-for-agent

Blocked by: [Skill Header](../skill-header/spec.md), until `feat/skill-header` merges. This spec extends the `--version` output and `skillHeaderOf` that it adds. Terms are in [GLOSSARY.md](../../GLOSSARY.md): Skill, Skill Header, Operator.

## Problem Statement

An agent asked "what is new in this CLI", or one that has just run `update`, has no way to find the changelog of the version installed. npm ships a package's README whatever `files` says, but not its changelog, so most CLIs never ship one. Those that do ship one give no path to it. The agent has to guess at a file in `node_modules` or go online, and online it may read the changelog of a version other than the one that runs.

## Solution

A CLI declares its changelog in `package.json` beside its docs folder, and `createCli` reports one that is missing or not shipped. `--version` names its absolute path, so the Skill Header's `!` line hands the agent the changelog along with the docs. `update` names the changelog of the version it just installed. The header lets Claude Code read that file without a prompt and tells the agent when to read it.

## User Stories

1. As an agent asked what is new in a CLI, I want the changelog path of the installed version, so that I answer from the version that runs.
2. As an agent, I want piped `--version` to print `changelog` beside `version` and `docs`, so that the Skill Header's one call gives me all three.
3. As an agent, I want `changelog` to be `null` when the CLI declares none, so that I know there is none rather than searching for one.
4. As an agent that has just run `update`, I want its output to name the new version's changelog, so that I can read what changed since `from` before I call the CLI again.
5. As an agent in Claude Code, I want to read the declared changelog without a permission prompt, so that answering "what is new" does not interrupt the user.
6. As an agent, I want the Skill Header to tell me to read the changelog when asked what is new or after `update`, so that I know the file is there for that.
7. As a person at a terminal, I want `--version` to print a `changelog <path>` line, so that I can open it too.
8. As a CLI author, I want to declare my changelog as `agentcli.changelog` in `package.json`, so that it is found the same way as my docs folder.
9. As a CLI author, I want `createCli` to report a declared changelog that does not exist, lies outside the package, or is not in `files`, so that I never publish a package whose changelog npm left out.
10. As a CLI author, I want agentcli to accept any format of changelog, so that I keep the format I already use.
11. As a CLI author without a changelog, I want everything to work as before, so that the field stays optional.
12. As a CLI author, I want `skillHeaderOf` to include the changelog lines only when I declare one, so that the header never points at a file I do not ship.
13. As an Operator running `update` by hand, I want the changelog path in its output, so that I can see what I just upgraded to.
14. As a reader of the examples, I want `todo` to ship and declare a changelog and `gh-agent` to declare none, so that both cases are shown.

## Implementation Decisions

- **Declaration.** `agentcli.changelog` is an optional string in `package.json`, relative to the package root, naming one file. It is read with `agentcli.docs` and validated by the same rules, as one more of `createCli`'s issues (ADR 0002):
  - inside the package after following links;
  - a file that exists;
  - covered by `files`, using the coverage rule the Skills and docs use.

  Its content and format are not checked.
- **CLI info.** The CLI info read from `package.json` gains `changelog`, an absolute path or `null`. It is `null` for a CLI built with `version` and no `packageDir`. `ctx.cli.changelog` exposes it, as `ctx.cli.docs` does.
- **`--version`.**
  - Piped, or with `--json`, it prints `{ "version": string, "docs": string | null, "changelog": string | null }`.
  - On a TTY it adds a `changelog <path>` line after the `docs` line, and leaves it out when the changelog is `null`.
- **`update`.** Its output gains `changelog`: the absolute path of the changelog in the version now installed, or `null` when that version declares none. The old version's code reads the declaration from the new installed package, as it already reads its Skills (ADR 0014). `update --dry-run` reports `changelog: null`, since nothing new is on disk. `setup`'s output does not change.
- **`skillHeaderOf`.** When the package declares a changelog:
  - `allowed-tools` gains `Read(//**/node_modules/<package name>/<changelog path>)`;
  - the body gains one sentence: when asked what is new, or after `update`, read the file the `changelog` field above names.
- **Docs.**
  - `create-cli.md` documents `agentcli.changelog` beside the docs folder.
  - `setup.md` documents the `changelog` field of `update`'s output.
  - `ship-a-cli.md` adds the changelog to the `package.json` example and `files`, with a note that npm ships README but not a changelog unless `files` names it.
- **Examples.** `examples/todo` gets a `CHANGELOG.md`, declared and in `files`. `examples/github` declares none.
- **CHANGELOG.** One line under `## Unreleased` for each of: `agentcli.changelog`, `--version`'s `changelog`, `update`'s `changelog`, and the header's changelog lines.
- **ADR 0017.** Its sentence on `--version` printing `{ version, docs }` gains `changelog`.

## Testing Decisions

- Test external behaviour through the seams the Skill Header spec uses. All of them exist, and no new seam is needed.
  1. `cli.run(["--version"], { isTTY })` for the three-field JSON, the TTY line, and `changelog: null`. Prior art: `help.test.ts`, `package.test.ts`.
  2. `createCli` issues for a changelog that is missing, is outside the package, is a folder, or is not covered by `files`. Prior art: the docs folder cases in `package.test.ts`.
  3. The `test/setup` machine (`setUpAt`, `runOn`) for `update` naming the changelog of the version it installs: one that declares it, one that drops it (`null`), and `--dry-run` (`null`). Prior art: `update.test.ts`.
  4. `skillHeaderOf` fixtures with and without a declared changelog, asserting the `Read` entry and that the sentence names `changelog`. Prior art: its own tests from the Skill Header spec.
- The `todo` example's tests assert its header includes the changelog lines, and `gh-agent`'s assert it does not.

## Out of Scope

- Extracting the entries between `from` and the new version, or any parsing of the changelog.
- Requiring or checking a changelog format.
- A changelog in `setup`'s output.
- Exposing the package root README to agents. It stays for people (the npm page and the Setup Line). Agents enter through `docs/README.md`.

## Further Notes

- npm 12, measured with `npm pack --dry-run`: a package with `files: ["dist"]` ships `README.md` and `LICENSE` but not `CHANGELOG.md`.
- agentcli's own release adds the root `CHANGELOG.md` to its tarball, but that step is not available to CLIs built with agentcli, hence the declaration.
