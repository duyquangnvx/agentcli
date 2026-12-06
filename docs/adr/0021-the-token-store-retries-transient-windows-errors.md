---
status: accepted
---

# The token store retries transient Windows errors

On Windows, libuv renames with `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`, which cannot replace a file another call holds open, and an unlinked file keeps its name, delete-pending, for a short gap. Both surface as `EPERM` (sometimes `EACCES` or `EBUSY`), so concurrent calls on the `/auth` token store failed where POSIX succeeds: 196 of 600 concurrent `replaceWith` calls, and stale-lock takeovers whose `release()` hit an `EPERM` and stranded the lock until `LOCK_WAIT_MS`.

Every `open`, `rename`, `rm` and `unlink` of a store file therefore goes through one bounded retry in `src/internal/atomic-file.ts`. It retries only on win32 and only on `EPERM`, `EACCES` or `EBUSY`, backing off exponentially from 1 ms to at most 50 ms between tries, until a 5 s deadline. It fails at once when something other than a regular file stands at a path it touches, since that refusal is permanent. POSIX never retries: an `EPERM` there is permanent. The Update Check cache, which a background check replaces while a `--version` reads it (ADR 0046), and `/setup`'s `skills.json` are replaced through the same module; past the deadline, a `skills.json` Windows still refuses as denied fails `WRITE_DENIED`, as a denial did at once before. The lock stays the `link` lock, and the logic in `store-lock.ts` (stale, guard, takeover) is the same on every platform; only the primitives it calls differ.

Past the deadline, as when an antivirus or backup holds a file, a locked write and a read both fail `TOKEN_STORE_BUSY`, never `TOKEN_STORE_UNREADABLE`, since a busy store is not a damaged one; the rerun is the retry (ADR 0004).

On Windows, several concurrent renames of one name can each succeed by moving the same file in turn. `removeStaleGuard` is believed to still converge, and stress runs of 100 × 16 takeovers passed, but this is not proven.

## Considered Options

- A rename with POSIX semantics (`FILE_RENAME_POSIX_SEMANTICS`) through a native addon: rejected, for the reason ADR 0013 rejected the keychain: a native addon can break an `npx` install.
- A Windows-only handle lock through `UV_FS_O_EXLOCK`: rejected, it is a second code path, an undocumented Node flag, and it has no takeover of a hung holder.
- A `mkdir` lock: rejected, it has the same delete-pending gap.
