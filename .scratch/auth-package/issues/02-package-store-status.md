# 02: Package, token store, lock, `status` and `auth` without refresh

Status: ready-for-agent

**What to build:**

1. Create the `@duyquangnvx/agentcli-auth` workspace package: kernel and zod as peerDependencies, and setup's build config and `source` export condition. Add it to the root typecheck, the release script and `test:pack`, which installs kernel + auth side by side, type-checks a CLI using `oauth` and runs its `status`.
2. `oauth({ clientId, metadata, scope?, tokenEnv })` returning `{ login, logout, status, auth }`. `login` and `logout` are placeholders until 03 and 05.
3. The token store in `configDir(ctx.cli, ctx.env)/auth/`: modes, chmod of an existing folder, atomic writes from per-write temporary names, and zod-validated reads.
4. The lock: `O_EXCL`, `{ pid, takenAt }`, stale takeover by dead pid or `LOCK_STALE_MS`, `LOCK_POLL_MS`, `LOCK_WAIT_MS` and `ctx.signal`, all timed on `ctx.clock`.
5. `status`, as in the sign-in spec.
6. `auth`: `tokenEnv` first, then the stored Token Set without refresh; `AUTH_REQUIRED` with `run` naming `login`; `TOKEN_STORE_UNREADABLE`; `rejected()` with `tokenEnv` set.

See `../spec.md` (Package, Interface, Token store and lock) and the sign-in spec (Token store, `auth` Resource, `status`).

**Blocked by:** 01

- [ ] Behaviours: Package and `auth` from the environment, Store and lock, `status`
- [ ] `pnpm check` passes, `test:pack` included; `pnpm pack --dry-run` in the new package lists only what it ships
- [ ] An `## Unreleased` line in CHANGELOG
