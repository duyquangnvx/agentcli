# Windows

Status: needs-triage

This spec makes the kernel, `/setup` and `/auth` work on Windows and makes CI hold them there. The design was grilled on 2026-11-24. Domain terms are defined in [GLOSSARY.md](../../GLOSSARY.md).

## Problem Statement

On 2026-11-24, a run on Windows 11 (Node 24.21, libuv 1.52.1) showed three gaps that CI's Windows job, which runs only `vitest --project unit`, could not see:

- A CLI on the kernel hangs for good when its caller stops reading stderr. On Windows, Node writes to a stdout or stderr pipe synchronously (Node docs, [A note on process I/O](https://nodejs.org/api/process.html#a-note-on-process-io)). Once the pipe's buffer (about 64–80 KB) is full, the write blocks the main thread mid-command, so the flush grace never starts. A Python caller with `stderr=PIPE` that reads 1 KB and stops hangs the same way.
- The `/auth` token store fails with `EPERM` under concurrency. libuv renames with `MoveFileExW`, which cannot replace a file that has an open handle, and `readStore` reads without the lock. An unlink leaves the name delete-pending for a short gap inside the same call. Run against `src/auth`, 196 of 600 concurrent `replaceWith` calls failed. In stale-lock takeover, an `EPERM` inside `release()` strands the lock, and the other calls wait out `LOCK_WAIT_MS`.
- The store follows symlinks, because `O_NOFOLLOW` is undefined on Windows. Its `0600`/`0700` modes do nothing there.

## Solution

### Scope

- The kernel, `/setup` and `/auth` are supported on Windows: a failure there is a bug.
- `/testkit` keeps rejecting win32. `checkConformance` needs POSIX process groups and signals.
- The private eval package is POSIX-only as written. It hard-codes `/usr/bin`, and Windows' temp folder sits under the home folder that holds `.claude/`.

### What supported means in CI

- The Windows job runs `pnpm check`, as Linux and macOS do, without the `eval-runs` project.
- A win32 skip is permanent only for behaviour that is decided to differ on Windows, and it points to that decision. Those decisions are:
  - the testkit rejects win32;
  - the eval is POSIX-only;
  - the Contract's signal handling is POSIX-only;
  - file modes are POSIX-only, so a test that denies access with `chmod` skips on Windows ([Node's file modes](https://nodejs.org/api/fs.html#file-modes));
  - Windows resolves `..` in a symlink's target lexically, before following the links in it, so a link that climbs out through a symlinked folder points elsewhere there. Approved by the Maintainer on 2026-11-24 during ticket 06.
- No skip may point at `.scratch/windows/` once this effort is done.

### Kernel: asynchronous stdio on Windows

- In `main()`, on win32, a stdout or stderr that is a pipe is switched back to asynchronous libuv writes. That gives the flush grace the POSIX semantics it was designed for. It takes Node internals (`_handle.setBlocking(false)`, restoring `net.Socket`'s `_write`/`_writev`), because every public route failed:
  - `fs.write(2)` and a Worker leave `process.exit` waiting on the blocked write;
  - `net.Socket({ fd: 2 })` takes the same synchronous branch.
- The switch checks that those internals exist and keeps today's behaviour when they do not. Windows CI catches a Node release that changes them.
- With the pipe closed by the reader, an asynchronous write on Windows fails with `EAGAIN`, not `EPIPE`. `dropEpipe` must drop that error too, so a call with a closed stderr still exits 0.
- The Contract's signal section (exit 130/143, the grace) is POSIX-only, and `docs/contract.md` says so. On Windows, `child.kill()` is TerminateProcess.

### `/auth`: transient Windows errors

- One code path for every platform. Platform differences stay inside the primitives in `files.ts`. The logic in `lock.ts` (stale, guard, takeover) is unchanged.
- Every `open`, `rename`, `rm` and `unlink` of the store goes through one bounded retry:
  - It retries only on win32, and only on `EPERM`/`EACCES`/`EBUSY`.
  - It backs off exponentially from 1 ms, at most 50 ms between tries, until a named deadline of 5 s.
  - It fails at once when the target is not a regular file.
  - POSIX never retries, since an `EPERM` there is permanent.
  - A third party (antivirus, backup) that holds a file past the deadline gets `TOKEN_STORE_BUSY` or `TOKEN_STORE_UNREADABLE`, and the rerun is the retry (ADR 0004).
- The lock stays the `link` lock.
- Readers treat a transient win32 open error through the same retry, not as a damaged store.
- Rejected:
  - a POSIX-semantics rename through a native addon, for the reason ADR 0013 rejected the keychain;
  - a Windows-only `UV_FS_O_EXLOCK` handle lock, which is a second code path, an undocumented Node flag, and has no takeover of a hung holder;
  - a `mkdir` lock, which has the same delete-pending gap.

### `/auth`: symlink check

- The check is the same on every platform, after CERT POS35-C:
  1. `lstat` the path; it must be a regular file.
  2. `open` it, with `O_NOFOLLOW` where Node defines it.
  3. `fstat({ bigint: true })` the handle; it must have the same `ino` and `dev`. Bigint is needed because NTFS `ino` can pass 2^53.
  4. On a mismatch, `lstat` again. A symlink is a damaged store. Anything else is a writer's legitimate replace, so read again a few times.
- This detects a damaged store. It is not a privilege boundary: whoever can make the symlink already runs as the user.

### `/auth`: who can read the store on Windows

- The store relies on the user profile's ACL: by default, the user, SYSTEM and Administrators. The `/auth` reference says so, and so does a sentence in ADR 0013's consequences.
- An `XDG_CONFIG_HOME` outside the profile inherits that folder's ACL, and the reference notes it.
- No `icacls`.
- The mode tests skip on win32 for good, pointing to this.

## Decisions to record

- ADR 0020: asynchronous stdio pipes on win32 through Node internals.
- ADR 0021: a bounded retry of transient Windows errors in the token store, over a native rename or an `O_EXLOCK` lock.
- ADR 0013: one sentence on the Windows ACL.

## Out of Scope

- `/testkit` on Windows.
- The eval package on Windows.
- Signal emulation on Windows.
- Tightening ACLs with `icacls`; the OS keychain (ADR 0013).
- SMB shares and FAT volumes, whose file IDs and delete semantics differ.

## Slices

1. [01-windows-runs-pnpm-check](issues/01-windows-runs-pnpm-check.md)
2. [02-async-stdio-on-windows](issues/02-async-stdio-on-windows.md)
3. [03-auth-transient-retry](issues/03-auth-transient-retry.md)
4. [04-auth-symlink-check](issues/04-auth-symlink-check.md)
5. [05-auth-acl](issues/05-auth-acl.md)
6. [06-audit-remaining-win32-skips](issues/06-audit-remaining-win32-skips.md)
