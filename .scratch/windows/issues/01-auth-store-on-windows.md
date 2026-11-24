# 01: The auth token store is unsafe and racy on Windows

Status: needs-triage

On 2026-11-24, `pnpm exec vitest run --project unit` on Windows 11 (Node 24.21) failed 10 tests in `packages/agentcli/test/auth/`. They now skip on win32 and point here. Three separate causes:

- **Concurrent writes and stale-lock takeover fail with `EPERM`.** Windows refuses to `rename` over, or open, a file another handle holds or has pending deletion:

  ```
  × concurrent writes each use a temporary name of their own: one whole file is left, and no temporary file
  Error: EPERM: operation not permitted, rename '...\auth\.tokens.json.<uuid>.tmp' -> '...\auth\tokens.json'
  × calls taking over one stale lock at once never both hold it
  Error: EPERM: operation not permitted, open '...\auth\lock'
  × two pollers that both get slow_down store both increases
  AssertionError: expected [ 4, 1 ] to deeply equal [ +0, +0 ]
  ```

- **Symlinks are followed.** `src/auth/files.ts` opens with `O_NOFOLLOW`, which Node leaves undefined on Windows, so a symlinked `tokens.json` or `lock` is read through instead of failing `TOKEN_STORE_UNREADABLE`:

  ```
  × a symlinked tokens.json is a damaged store: logout removes the link without revoking, and its target is untouched
  AssertionError: expected undefined to be 'TOKEN_STORE_UNREADABLE'
  × a symlink or a FIFO in place of the lock file is a damaged store, failing at once, and logout repairs it
  AssertionError: expected [ 4, 'TOKEN_STORE_BUSY' ] to deeply equal [ 1, 'TOKEN_STORE_UNREADABLE' ]
  ```

- **`0600` and `0700` mean nothing.** Windows reports every file as `0666` (`expected 438 to be 384`); who can read the store is set by the profile folder's ACL, not by the mode the store sets.

`gh-agent auth login` runs on Windows today with all three gaps. To decide: whether `/auth` supports Windows (a lock and atomic replace that work there, a symlink check that does not rely on `O_NOFOLLOW`, an ACL story), or refuses win32 with a clear error, as `checkConformance` does.
