# 06: Audit the remaining win32 skips

Status: needs-triage

**What to build:** The spec's rule (What supported means in CI) applies: each remaining win32 skip is either fixed, or it points to a decision that the behaviour differs on Windows. Where no such decision exists, record one in the spec, with the Maintainer's approval, or fix the code.

The skips found on 2026-11-24:

- **`packages/agentcli/test/setup/`:**
  - `real-npm.test.ts`: lines 159, 226, 238, 256, 301.
  - `cancel.test.ts:120`: skipped where `pgrep` is missing.
  - `setup.test.ts:253`.
  - `skill-issues.test.ts`: lines 117, 146, 174.
  - `skill-record.test.ts:57`.
  - `skill-safety.test.ts`: lines 52, 149.
  - `skill-sync.test.ts`: lines 666, 685, 711.
  - `update.test.ts:188`. `update.test.ts:176` is skipped unless the filesystem is case-insensitive.
- **`packages/agentcli/test/upload.test.ts:83`.**
- **`packages/eval/test/plan.test.ts:177`:** POSIX-only by the spec's scope, so point it there.

Most of these rest on POSIX file modes, symlinks, unreadable files or signals. `/setup` is supported on Windows. A skip that hides a real `/setup` gap becomes its own ticket in this folder.

- [x] Every win32 skip in the repo names the decision it rests on, or is gone
- [x] Any `/setup` gap found has its own ticket

## Comments

Audited on Windows 11 by running each skipped test:

- Passed, skip removed: `real-npm.test.ts` (all 5), `skill-issues.test.ts` (the two symlink tests), `skill-record.test.ts:57`.
- A test fixture bug, fixed: `update.test.ts` "path loops on itself" looped `prefix/lib`, which the Windows layout lacks; it now loops the global `node_modules` folder there.
- `chmod`-staged denials (`setup.test.ts`, `skill-issues.test.ts`, `skill-safety.test.ts`, `skill-sync.test.ts` × 3, `upload.test.ts`): `testWithFileModes`, pointing to Node's file-modes docs.
- `skill-safety.test.ts` "climbs out through a symlinked folder": Windows resolves `..` in a link's target lexically, so the link points at setup's own copy and removing it is right. New decision, approved by the Maintainer, recorded in the spec; `testWithPhysicalSymlinks`.
- `cancel.test.ts`: it sends SIGTERM, so it is `testWithSignals`, pointing to the Contract.
- `packages/eval/test/plan.test.ts`: points to `packages/eval/README.md`, which now says the eval is POSIX-only.
- No `/setup` gap found, so no new ticket.
