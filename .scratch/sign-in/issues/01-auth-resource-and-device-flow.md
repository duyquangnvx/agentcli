# 01: `oauth` with the `auth` Resource and the two-call device flow

Status: ready-for-agent

**What to build:** The `agentcli/auth` subpath with `oauth(...)` returning `{ login, logout, auth }`; the `auth` Resource with `token()`, the `tokenEnv` override and `AUTH_REQUIRED`; `login` with the two-call device flow only (`--device` implied for now); token storage through `cli-auth`'s `fileStorage` and `fileLock`; `logout`. Fake server in tests. The Biome boundary, `exports`, `test:pack`. See `../spec.md`.

**Blocked by:** resources 01

- [ ] First `login` returns `pending` with `userCode` and `verificationUri` and no device code anywhere in stdout or stderr
- [ ] Second `login`, after the fake server approves, returns `signed-in` and stores a set readable only by the user
- [ ] An expired pending flow starts a new one
- [ ] `ctx.auth.token()` returns the stored token, refreshes it near expiry, and prefers `tokenEnv` when set
- [ ] Two processes refreshing at once send one refresh request
- [ ] No stored set fails `AUTH_REQUIRED`, exit 5, hint naming `login`
- [ ] `logout` revokes and clears; run twice, it succeeds twice
- [ ] An `### Added` line in CHANGELOG
