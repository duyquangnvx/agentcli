# 03: A `File` in output prints its name, size and type

Status: resolved

**What to build:** When stdout serializes data or changes, a `File` at any depth prints as `{"name","size","type"}` and a `Blob` as `{"size","type"}`, in JSON and TTY mode. `RunResult.data` is unchanged. See `../spec.md`.

**Blocked by:** None

- [x] `--dry-run` of a write command whose `plan` returns `{ file: await ctx.openFile(path) }` prints the file's name, size and type
- [x] A `Blob` nested in an array prints `{"size","type"}`
- [x] `--fields file.name` projects it
- [x] `docs/how-to/call-an-api.md` drops the workaround that returned `name` and `bytes` beside the `File`, if the page still needs it
- [x] A line under `## Unreleased` in CHANGELOG.md
