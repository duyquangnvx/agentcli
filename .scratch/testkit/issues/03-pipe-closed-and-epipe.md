# 03: `pipe-closed` check and a quiet EPIPE

Status: ready-for-agent

**What to build:** The `pipe-closed` check, which closes the parent's read end of each `read` example's stdout right after spawn, before the child writes (and, in a second call, its stderr), and the framework fix it exposes: a write to a closed stdout or stderr is dropped silently, and the call exits with its own code. See `../spec.md`.

**Blocked by:** 01

- [ ] On the example CLI with an empty store, `pipe-closed` fails before the fix, naming the EPIPE stack, and passes after it
- [ ] A fake binary that crashes on EPIPE fails `pipe-closed`
- [ ] `todo list` spawned with its stdout closed prints no stack and exits 0; spawned with its stderr closed, it exits 0
- [ ] A fixture binary whose `read` example fails with a `notFound` code, spawned with its stderr closed, still exits 3, and `pipe-closed` passes on it
- [ ] A `### Fixed` line in CHANGELOG
