# Skill Header

Status: ready-for-agent

See [ADR 0017](../../docs/adr/0017-a-skill-points-at-the-installed-docs.md), which amends [ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md). Terms are in [GLOSSARY.md](../../GLOSSARY.md): Skill, Skill Header, Setup Line.

## Problem Statement

A CLI's Skill holds its workflows, and `setup` copies it to `~/.agents/skills/` with the docs folder linked inside. Once copied, the Skill stays as it was installed: a CLI upgraded with `npm i -g`, a Skill synced by another tool, or a Skill installed by an older `setup` teaches the workflows of another version. An agent reading it has no way to tell. It also cannot tell from the Skill whether the CLI is on the machine at all, so it either runs the CLI and fails, or reinstalls it when it is already there. A CLI author has no standard text for this, so each one writes their own, and some get it wrong: for example, they tell agents in harnesses that do not run `!` lines to reinstall.

## Solution

A Skill holds its description and a Skill Header. When the Skill loads, the header runs `<bin> --version`, which prints the installed version and the absolute path of its docs folder. The agent then reads the docs of the version that runs, starting from `README.md`. The workflows and what to do on each error move into the docs folder. When the CLI is missing, the header gives the Setup Line, and also what to do when a sandbox refuses it and what to ask under nvm. An author gets the header from `skillHeaderOf(packageDir)`, pastes it into `SKILL.md`, and asserts it in a test. `setup` stops linking the docs into installed Skills.

## User Stories

1. As an agent, I want a Skill to tell me whether its CLI is installed when the Skill loads, so that I neither run a missing CLI nor reinstall one that is there.
2. As an agent, I want the Skill to give me the absolute path of the installed version's docs folder, so that I read the workflows that match the CLI I will run.
3. As an agent, I want to know which docs file to read first, so that I start from the workflow overview rather than a random reference page.
4. As an agent, I want piped `<bin> --version` to print one JSON object with `version` and `docs`, so that I read both fields without parsing text.
5. As an agent, I want `docs` to be `null` when the CLI declares no docs folder, so that I know there is nothing to read rather than guessing a path.
6. As an agent in a harness that shows the `!` line unrun, I want the header to tell me to run `<bin> --version` myself, so that I do not reinstall a CLI that is installed.
7. As an agent, I want the header to give the exact Setup Line, with its registry flag, so that I install the right package and not whatever npm package holds the bare name.
8. As an agent in a sandbox that refuses the Setup Line, I want to be told to ask the user to type it with `!`, so that the install still happens.
9. As an agent under nvm, I want to be told that each Node has its own global packages, so that when the user says the CLI is installed I ask which Node their terminal runs.
10. As an agent in Claude Code, I want the header's `--version` call to need no permission prompt, so that the Skill loads without interrupting the user.
11. As an agent in Claude Code, I want to read the installed docs without a permission prompt for each file, so that following the docs is cheap.
12. As a person at a terminal, I want `<bin> --version` to print the version and the docs path as readable lines, so that I can find the docs too.
13. As a CLI author, I want `skillHeaderOf(packageDir)` to return the header for my package, so that I never write the install-check text by hand.
14. As a CLI author, I want the header's bin name taken from my `package.json` `bin`, so that it names the command users run.
15. As a CLI author whose package has several bins, I want to name which bin the header calls, so that the header runs the right one.
16. As a CLI author, I want the header to take its registry from `publishConfig.registry`, or from an option, so that it matches `setupLineOf`.
17. As a CLI author shipping several Skills, I want each Skill's header to name its own first docs file, so that each Skill leads the agent into its own workflow.
18. As a CLI author, I want `createCli` to report a declared docs folder that has no `README.md`, so that a header pointing at `README.md` never points at nothing.
19. As a CLI author, I want to write more text below the header, so that a Skill can still carry a rule the agent must see before reading the docs.
20. As a CLI author, I want `setup` to install my Skill whether or not it holds the header, so that a header that changes in a later agentcli never breaks the install of my older CLI.
21. As a CLI author, I want the ship-a-cli guide to show the header and a test that asserts it, so that I keep my Skill in step with agentcli's header.
22. As a CLI author, I want the guide to say the workflows go in the docs folder and the Skill carries the description and the header, so that I split the content the way agents read it.
23. As a CLI author, I want a Skill folder that holds a `docs` folder to be allowed, so that I can ship files beside `SKILL.md` without breaking the install.
24. As an Operator, I want `setup` and `update` to stop placing a `docs` link in each Skill, so that installed Skills are plain folders with nothing to go stale.
25. As an Operator upgrading from a version that placed a `docs` link, I want `update` to replace the Skill without it, so that no dangling link stays behind.
26. As a reader of the examples, I want the `todo` and `gh-agent` Skills to hold only a description and a header, with their workflows in `docs/README.md`, so that the examples show the pattern.
27. As a maintainer, I want an Eval Task comparing the full-Skill Variant with the header Variant on a `todo` task, so that the change is settled by how agents behave.

## Implementation Decisions

- **`--version` output.** Piped, or with `--json`, `--version` prints `{ "version": string, "docs": string | null }`. `docs` is the docs folder's absolute path, the same path root `--help` names. A CLI built with a `version` option and no `packageDir` prints `docs: null`. On a TTY it prints the version on the first line and `docs <path>` on the second, leaving the second line out when there is no docs folder. `--version` stays answered without a call, as today.
- **Docs entry file.** When `agentcli.docs` is declared, `createCli` reports a missing `README.md` directly in that folder, along with its other issues (ADR 0002).
- **`skillHeaderOf(packageDir, options?)`**, exported from the `/setup` subpath next to `setupLineOf`. Options: `bin?` (required when `package.json` `bin` has several entries, and otherwise it must name one of them), `start?` (the docs file named as the first to read, `README.md` by default), `registry?` (as in `setupLineOf`). It returns the header text: the `allowed-tools` frontmatter line and the body block, which the author places in `SKILL.md`. It throws on a package with no `bin`, an unknown `bin` name, or a package that declares no docs folder.
- **Header content.**
  - `allowed-tools` grants `Bash(<bin> --version)` and `Read(//**/node_modules/<package name>/<docs path>/**)`.
  - The body opens with `` !`<bin> --version 2>&1 || echo "<bin>: not installed"` ``.
  - It tells the agent to read the `docs` folder the output names, starting at `start`, before any other `<bin>` command.
  - If the line appears unrun, as a command, the agent runs `<bin> --version` itself.
  - If that output says not installed, or names no docs, the agent runs the Setup Line. A bare `npx <bin>` runs whatever package holds the name.
  - When a sandbox refuses the Setup Line, the agent asks the user to type it with `!`.
  - Under nvm, the agent asks which Node the user's terminal runs.
- **Setup.** `setup` and `update` copy each Skill as it is in the package, with no `docs` link or docs copy. The installed declaration and `skillIssues` no longer report a Skill holding a `docs` folder. Copy hashes in `skills.json` cover only what the package ships, so the first `update` after this change replaces a recorded copy, which drops its old link.
- **Docs and guidance.**
  - `ship-a-cli.md`: "Write the Skill" shows the description plus `skillHeaderOf`'s output, moves workflows to `docs/README.md`, and shows a test asserting the header.
  - `create-cli.md`, "The docs folder": drops the line about linking into Skills, adds the `README.md` rule, and states that `--version` names the folder.
  - `setup.md`: drops the docs link from what `setup` does and documents `skillHeaderOf`.
- **Examples.** The `todo` and `gh-agent` Skills become a description plus header. Their current workflow bullets move into `examples/*/docs/README.md` (`gh-agent` gains a docs folder in `package.json`). Their tests assert the header.
- **CHANGELOG.** Under `## Unreleased`: `--version` prints `{ version, docs }`; `setup` no longer links docs into Skills; a Skill may hold a `docs` folder; `createCli` requires `README.md` in a declared docs folder; new `skillHeaderOf`.

## Testing Decisions

- Test through public seams only. All of them exist except `skillHeaderOf`, which is a new export on the existing `/setup` subpath:
  1. `cli.run(["--version"], { isTTY })`, in-process, for both output shapes and `docs: null`. Prior art: `help.test.ts`, `package.test.ts`.
  2. `createCli` issues for a docs folder without `README.md`. Prior art: `package.test.ts`, `validate.test.ts`.
  3. The `test/setup` machine (`setUpAt`, `runOn`) for setup and update placing no `docs` link, and an update over an old copy that held one. `skill-docs.test.ts` covers the link today and is rewritten around the new behaviour. `skill-issues.test.ts` and `skill-sync.test.ts` lose their "holds a docs folder" cases.
  4. `skillHeaderOf` against fixture packages: one bin, several bins with and without `bin`, a scoped package with `publishConfig.registry`, a custom `start`, no docs, no bin. Assert on the parts that carry decisions (the `!` line, the Setup Line, the two `allowed-tools` entries, the start file), not on the whole text, so wording can change. Prior art: `setup-line.test.ts`.
- The example CLIs' tests assert that each `SKILL.md` contains `skillHeaderOf(...)`'s output, the way they assert the Setup Line today.
- `test:pack` imports `skillHeaderOf` from the packed `/setup` entry.
- No test runs Claude Code to expand the `!` line. The Eval Task is the check that agents behave as intended.

## Out of Scope

- A changelog path in `--version` or a declared changelog in `package.json`.
- `setup` inserting or checking the header in a Skill.
- Generating a whole `SKILL.md` from `package.json`.
- Harness-specific syntax other than Claude Code's `!` line and `allowed-tools`.
- The Eval Task itself: it follows the implementation as its own ticket.

## Further Notes

- `docs/adr/0017-a-skill-points-at-the-installed-docs.md` and the glossary entries were written during the grilling session.
- `zps-godot`'s installed Skill is the reference this pattern came from. Its `--version` prints text lines; agentcli's prints JSON when piped (ADR 0006).
