# 04: `help <command>` prints that command's help

Status: resolved

**What to build:** `cli help` and `cli help <path…>` print the same help as `cli --help` and `cli <path…> --help`, unless the tree has its own top-level `help`. See `../spec.md`.

**Blocked by:** None

- [x] `todo help` equals `todo --help`; `todo help add` equals `todo add --help`; a nested group path works
- [x] `todo help nope` fails as `UNKNOWN_COMMAND` with the usual hint
- [x] A CLI with its own `help` command runs that command, and the alias is off
- [x] Root help mentions `help <command>`
- [x] A line under `## Unreleased` in CHANGELOG.md
