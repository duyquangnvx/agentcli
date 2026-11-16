# 02: A switch followed by `true` or `false` is a usage error

Status: ready-for-agent

**What to build:** A boolean flag (the command's or a global one) followed by the argument `true` or `false` fails as `UNEXPECTED_ARGUMENT` with a hint naming the switch's forms, instead of the word becoming a positional. See `../spec.md`.

**Blocked by:** None

- [ ] `todo add --json false` and `todo add --dry-run true` fail with exit 2, and nothing is created
- [ ] `todo list --all false` fails with a hint like "`--all` takes no value: write `--all`, or `--all=false`."
- [ ] `todo list --all=false`, `--no-all`, and `todo add -- true` keep working
- [ ] The JSON-mode check (`wantsJson`) reads these argv the same way the parser does
- [ ] A line under `## Unreleased` in CHANGELOG.md
