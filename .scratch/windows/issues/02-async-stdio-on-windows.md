# 02: Asynchronous stdio pipes on Windows

Status: needs-triage

**What to build:** See `../spec.md` (Kernel: asynchronous stdio on Windows).

1. In `main()`, on win32, switch a stdout or stderr that is a pipe to asynchronous libuv writes. Call `_handle.setBlocking(false)` and restore `net.Socket.prototype`'s `_write`/`_writev`. Check that those internals exist, and keep today's behaviour when they do not. A comment of at most two sentences links Node's "A note on process I/O" and ADR 0020.
2. `dropEpipe` also drops the `EAGAIN` that a win32 write to a pipe closed by its reader fails with, so a call with a closed stderr still exits 0.
3. Remove the win32 skip from "a log nobody reads cannot hold back the data for good" in `test/process.test.ts`. Add the same test for a caller that stops reading stdout.
4. Write ADR 0020.

## Evidence (2026-11-24, Windows 11, Node 24.21)

The test timed out at 10000 ms. Read alone, the `flood` fixture with stderr paused after its first 64 KB chunk was still alive at 8 s with an empty stdout. A minimal child's trace stops at "before 2MB stderr write": no interval tick, no timer. About 80 KB of stderr fits before a write blocks.

Node 24.21's `net.Socket` constructor has a branch for fd 1/2 on Windows pipes: `setBlocking(true)`, `_writev = null`, `_write = makeSyncWrite(fd)`.

A preload doing step 1 made the fixture print `"done"` at 653 ms and exit 0 at 1165 ms with stderr stalled. A Python caller and an `overlapped` stdio caller gave the same result. Under `2>&1`, the order of log, Framework Line, then data held. With stderr closed, it surfaced the `EAGAIN` exit 1 that step 2 fixes. Public routes failed: `fs.write(2)` and a Worker make `process.exit` wait on the blocked write, and `net.Socket({ fd: 2 })` takes the synchronous branch.

- [x] Both stalled-pipe tests pass on Windows and POSIX
- [x] A call with a closed stderr exits 0 on Windows
- [x] ADR 0020
- [x] An `## Unreleased` line in CHANGELOG
