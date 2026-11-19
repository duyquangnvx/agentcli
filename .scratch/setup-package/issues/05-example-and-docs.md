# 05: Example CLI and docs

Status: resolved

Blocked by: 04

**What to build:** Add `setup` and `update` to `examples/todo` through `globalSetup()`, with a test that its `skillIssues` is empty and that its README and Skill hold `setupLineOf`'s line. Rewrite `docs/how-to/ship-a-cli.md` to cover `files`, `publishConfig.registry`, `agentcli.skills` and `docs`, `globalSetup`, the Setup Line test and the `skillIssues` test. Link it from the README's Guides. Retitle ADR 0009 for the package, move ADR 0014 to accepted, and add the new package to README and AGENTS.md commands. See the setup spec (Docs), the skills spec (Elsewhere) and `../spec.md` (Further Notes).

- [x] Behaviours: Example and docs
- [x] The how-to's snippets type-check against the packages
- [x] Review `globalSetup`'s options and the `npm` Resource's shape against the example. Record any change in `../spec.md`
- [x] An `## Unreleased` line in CHANGELOG
