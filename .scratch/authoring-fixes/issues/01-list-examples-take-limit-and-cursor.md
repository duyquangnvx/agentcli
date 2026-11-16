# 01: A List Command's examples may set `limit` and `cursor`

Status: resolved

**What to build:** On a List Command, an example's `input` may also set `limit` and `cursor`; elsewhere it may not. See `../spec.md`.

**Blocked by:** None

- [x] `examples: [{ input: { limit: 10 } }]` on a List Command type-checks, and `--help` shows `… --limit 10`
- [x] The same example on a command without `list` is still a type error (a `@ts-expect-error` test)
- [x] An example with `limit: 0` is still a `createCli` issue
- [x] `docs/how-to/add-a-list-command.md` no longer says examples cannot set them, if it does
- [x] A line under `## Unreleased` in CHANGELOG.md
