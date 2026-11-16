# 03: A `File` in output prints its name, size and type

Status: ready-for-agent

**What to build:** When stdout serializes data or changes, a `File` at any depth prints as `{"name","size","type"}` and a `Blob` as `{"size","type"}`, in JSON and TTY mode. `RunResult.data` is unchanged. See `../spec.md`.

**Blocked by:** None

- [ ] `--dry-run` of a write command whose `plan` returns `{ file: await ctx.openFile(path) }` prints the file's name, size and type
- [ ] A `Blob` nested in an array prints `{"size","type"}`
- [ ] `--fields file.name` projects it
- [ ] `docs/how-to/call-an-api.md` drops the workaround that returned `name` and `bytes` beside the `File`, if the page still needs it
- [ ] A line under `## Unreleased` in CHANGELOG.md
