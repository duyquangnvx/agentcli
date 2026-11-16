# 01: Declare a List Command, bounded by `--limit`

Status: ready-for-agent

**What to build:** `list: { limit }` on a `read` command whose `output` is an array adds `--limit` (that default) and `--cursor` to its input, and a result longer than `limit` fails as `OUTPUT_INVALID`. `createCli` reports a List Command that is not `read`, whose output is not an array, or whose own input declares `limit` or `cursor`. `ctx.truncated` still works for now; 02 replaces it. See `../spec.md`.

**Blocked by:** None

- [ ] A List Command without `--limit` gets the declared default in its input; `--limit 3` overrides it; `--limit 0` and `--limit 1.5` are usage errors
- [ ] `--cursor abc` reaches `run` as `cursor: "abc"`; without it `cursor` is undefined
- [ ] `--help` and `--schema` show both fields with their descriptions and the default
- [ ] Returning more items than `limit` fails as `OUTPUT_INVALID`, exit 1
- [ ] `list` on a `write` command and a non-array `output` are type errors (a `@ts-expect-error` test) and `createCli` issues
- [ ] A List Command whose input declares `limit` or `cursor` is a `createCli` issue
- [ ] An `### Added` line under `## Unreleased` in CHANGELOG.md
