# 02: A stderr nobody reads holds back stdout on Windows

Status: needs-triage

On 2026-11-24, on Windows 11 (Node 24.21), this test in `packages/agentcli/test/process.test.ts` timed out at 10000 ms; it passes on POSIX and now skips on win32, pointing here:

```
× a log nobody reads cannot hold back the data for good: stdout is written past the flush grace
Error: Test timed out in 10000ms.
```

The test pauses the parent's read of the child's stderr while the `flood` fixture logs, and expects the data on stdout after the flush grace. Unverified guess: Node writes to a pipe synchronously on Windows, so a full stderr pipe blocks the child's event loop and the grace timer never fires. If so, a CLI on the kernel hangs on Windows whenever its caller stops reading stderr. First step: confirm with the fixture alone, then check Node's docs on `process.stderr` blocking per platform.
