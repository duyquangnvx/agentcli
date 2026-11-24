# 04: The token store detects a symlink without O_NOFOLLOW

Status: needs-triage

**What to build:** See `../spec.md` (`/auth`: symlink check).

1. Make `readRegular` in `src/auth/files.ts` do this on every platform:
   1. `lstat` the path; it must be a regular file.
   2. `open` it with `O_NOFOLLOW` and `O_NONBLOCK` where Node defines them.
   3. `fstat({ bigint: true })` the handle; it must be a regular file with the same `ino` and `dev`.
   4. On a mismatch, `lstat` again. A symlink is `damaged`. Anything else means a writer replaced the file in between, so read again, a bounded number of times.
2. Remove the win32 skips on the symlinked `tokens.json` and symlinked lock tests.

## Evidence (2026-11-24, Windows 11)

```
× a symlinked tokens.json is a damaged store: logout removes the link without revoking, and its target is untouched
AssertionError: expected undefined to be 'TOKEN_STORE_UNREADABLE'
× a symlink or a FIFO in place of the lock file is a damaged store, failing at once, and logout repairs it
AssertionError: expected [ 4, 'TOKEN_STORE_BUSY' ] to deeply equal [ 1, 'TOKEN_STORE_UNREADABLE' ]
```

- On Windows, `lstat` on a file symlink reports `isSymbolicLink()`, while `fstat` on the opened handle shows the target's `ino`, so they differ.
- A junction opens as a directory, which `isFile` already catches.
- `ino` is stable across calls and across rename. It is the NTFS sequence number shifted left 48 bits, OR the MFT index, so it can pass 2^53.
- FIFOs cannot exist on Windows.

- [x] Both tests pass on Windows and POSIX
- [x] An `## Unreleased` line in CHANGELOG
