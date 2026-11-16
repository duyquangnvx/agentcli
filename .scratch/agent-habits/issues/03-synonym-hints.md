# 03: Hints name the flag a common synonym meant

Status: resolved

**What to build:** When an unknown flag has no close spelling match, `UNKNOWN_FLAG`'s hint names the flag from the synonym table in `../spec.md`, subject to its "only when" column. One constant holds the table.

**Blocked by:** None

- [x] `todo list --output json`, `--format json` and `-o json` hint `--json` and that piped output is already JSON
- [x] `todo remove 1 --force` and `-f` hint `--yes`; `todo add X --force` does not
- [x] `todo list --per-page 5` and `-n 5` hint `--limit`; a command without `list` does not
- [x] A close spelling match still wins (`--prority` hints `--priority`)
- [x] A line under `## Unreleased` in CHANGELOG.md
