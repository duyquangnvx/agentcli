# 03: The token store retries transient Windows errors

Status: needs-triage

**What to build:** See `../spec.md` (`/auth`: transient Windows errors).

1. In `src/auth/files.ts`, add one bounded retry:
   - on win32 only, and only on `EPERM`/`EACCES`/`EBUSY`;
   - exponential backoff from 1 ms, at most 50 ms between tries, until a named 5 s deadline;
   - fail at once when the target is not a regular file.
2. Route every store `open`, `rename`, `rm` and `unlink` through that retry, including those in `lock.ts`: `readRegular`, `replaceWith`, `publish`, `removeEntry`, the guard's rename-aside, and each `rm` of the lock or guard. Leave the logic in `lock.ts` unchanged.
3. Remove the win32 skips on the concurrent-write, stale-takeover and `slow_down` pollers tests. The pollers failure (`[4, 1]` for `[0, 0]`) is assumed to follow from `EPERM rename`; confirm it.
4. Write ADR 0021.

## Evidence (2026-11-24, Windows 11, Node 24.21, libuv 1.52.1)

```
× concurrent writes each use a temporary name of their own: one whole file is left, and no temporary file
Error: EPERM: operation not permitted, rename '...\auth\.tokens.json.<uuid>.tmp' -> '...\auth\tokens.json'
× calls taking over one stale lock at once never both hold it
Error: EPERM: operation not permitted, open '...\auth\lock'
× two pollers that both get slow_down store both increases
AssertionError: expected [ 4, 1 ] to deeply equal [ +0, +0 ]
```

- libuv's `fs__rename` is `MoveFileExW(REPLACE_EXISTING)`, which cannot replace a file with open handles.
- `fs__unlink_rmdir` uses POSIX delete. The name is delete-pending only between `NtSetInformationFile` and `CloseHandle` in that one call.
- `ERROR_ACCESS_DENIED` and delete-pending both map to `EPERM`.
- Against `src/auth`, 196 of 600 concurrent `replaceWith` calls failed.
- Takeover failed 4 times in 30 rounds, with 14 BUSY failures in 53 s, because an `EPERM` in `release()` strands the lock.
- A prototype with this retry ran clean:
  - 100 × 20 concurrent writes;
  - 100 × 16 takeovers of a dead pid's lock;
  - a multi-process run with killed holders.

  It had 0 failures, 0 overlaps and 0 torn files. The longest wait was 0.8 s, or 1.6 s under a tight-loop reader.
- On Windows, several concurrent renames of one name can each succeed by moving the same file in turn. `removeStaleGuard` is believed to still converge. The stress runs passed, but this is not proven.

- [x] The three tests pass on Windows and POSIX
- [x] ADR 0021
- [x] An `## Unreleased` line in CHANGELOG

## Comments

- Confirmed: the pollers failure (`[4, 1]`) is gone with the retry alone, so it followed from `EPERM rename`.
- A store file held past the deadline now fails a locked write `TOKEN_STORE_BUSY` (`StoreFileHeld`, mapped in `openStore().locked`), as the spec states; before, the raw `EPERM` surfaced as `INTERNAL`. A win32-only test in `lock.test.ts` holds `tokens.json` open to pin it.
