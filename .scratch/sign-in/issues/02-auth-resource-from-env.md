# 02: `oauth` with an `auth` Resource reading `tokenEnv`

Status: resolved

Built by ../../auth-package/spec.md

**What to build:** The `agentcli/auth` subpath with `oauth(...)` returning `{ login, logout, status, auth }`; the `auth` Resource reading only the `tokenEnv` variable, declaring its Error Codes, failing `AUTH_REQUIRED` when unset, and `ctx.auth.rejected()`. `login`, `logout` and `status` are placeholders until 03 and 05. The Biome boundary, `exports` and `test:pack`. See `../spec.md`.

**Blocked by:** ../../resources/issues/01-define-and-use-a-resource.md, ../../calling-conventions/issues/01-ctx-fail.md, ../../testkit/issues/01-spawn-and-output-checks.md

- [ ] With `tokenEnv` set, `ctx.auth.token()` returns it, also when set only in the env file
- [ ] Unset, a command using `auth` fails `AUTH_REQUIRED`, exit 5, before `plan`, with a hint rendering `login`'s real path
- [ ] `await ctx.auth.rejected()` with `tokenEnv` set gives `AUTH_REQUIRED` with a hint naming the variable
- [ ] `--schema` lists `tokenEnv` and the Resource's Error Codes on each command using `auth`, with `AUTH_REQUIRED` as permission, `TOKEN_REJECTED` as retryable, and `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID` as failure
- [ ] Importing anything but the public entry, `node:*` or `src/home.ts` from `src/auth/` fails lint
- [ ] `test:pack` imports `agentcli/auth` from the installed tarball
- [ ] An `### Added` line in CHANGELOG
