---
status: accepted
---

# Asynchronous stdio pipes on Windows through Node internals

On Windows, Node writes to a stdout or stderr pipe synchronously ([A note on process I/O](https://nodejs.org/api/process.html#a-note-on-process-io)): `net.Socket`'s constructor calls `setBlocking(true)` on the pipe handle of fd 1 and 2, sets `_writev` to `null` and replaces `_write` with a synchronous write. Once a caller stops reading and the pipe's buffer (about 64–80 KB) is full, the write blocks the main thread mid-command, so the flush grace that lets a call end when nobody reads its output never starts, and the call hangs for good. `main()` therefore switches a stdout or stderr that is a pipe back to asynchronous writes on win32: it calls `_handle.setBlocking(false)` and removes the stream's own `_write` and `_writev`, so `net.Socket.prototype`'s take over, as on every other platform. It checks that each of those internals exists first and leaves the stream as Node made it when one does not; Windows CI runs `pnpm check`, whose stalled-pipe tests in `test/process.test.ts` catch a Node release that changes them.

An asynchronous write to a pipe its reader has closed fails with `EAGAIN` on Windows, not `EPIPE`, so on win32 `main()` drops `EAGAIN` as it drops `EPIPE`, and a call keeps its own exit code.

## Considered Options

- `fs.write` on fd 1 and 2, or writing from a Worker: rejected, `process.exit` waits on the blocked write either way.
- A new `net.Socket({ fd: 2 })`: rejected, it takes the same synchronous branch.
- Leaving writes synchronous and documenting that a caller must read both streams: rejected, a Python caller with `stderr=PIPE` that stops reading hangs the call, which the flush grace exists to prevent.
