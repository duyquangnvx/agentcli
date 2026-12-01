---
status: accepted, amended by ADR 0023, ADR 0028, ADR 0029 and ADR 0037
---

Amended by [ADR 0023](0023-one-token-store-per-server.md): one token store per server.

Amended by [ADR 0028](0028-refresh-tokens-in-the-os-credential-store.md): refresh tokens live in the OS credential store, reached through the OS's own tools.

Amended by [ADR 0029](0029-a-grant-is-a-device-grant-or-a-loopback-grant.md): a browser sign-in is no longer deferred: a Loopback Grant does it.

Amended by [ADR 0037](0037-a-dry-run-checks-what-the-call-would.md): a Dry Run needs the sign-in its call needs, and its refresh checks the refresh token before the apply.

# Sign-in tokens live in a file the CLI owns, read through a Resource

`@duyquangnvx/agentcli/auth` signs a person in with the OAuth device flow and keeps the token set (access, refresh, expiry) in the CLI's config folder, the file mode 0600 in a folder of mode 0700, under a file lock, never in the environment or the env file of ADR 0005. Commands get a token from the `auth` Resource (ADR 0011), which refreshes it in `create` when it nears expiry, before any `plan` runs (ADR 0001); a token variable set in the environment still wins, for CI and personal access tokens. A long-lived token in the environment is visible to every child process, the agent's included, and a refresh token rotates on each use, which an env file meant for an operator's hand-written values cannot hold safely. The lock matters because agents run commands in parallel, and two refreshes with one single-use refresh token sign the person out; a lock left by a killed process is taken over once stale, and waiting for it ends at a timeout or a signal. On Windows the file modes have no effect, so the store relies on the user profile's ACL (the user, SYSTEM and Administrators by default); the `/auth` reference says so, and agentcli does not tighten it with `icacls`.

`login` takes two calls: the first returns the user code and URL at once and stores the device code; its `apply` returns `ctx.again(pending)`, so the result ends with `next` repeating the same call (ADR 0012), which waits for approval. One blocking call would hide the code from the agent until the harness backgrounds it two minutes later, while the person waits.

Token storage, refresh, locking and the device flow are ours, in the `@duyquangnvx/agentcli/auth` subpath (ADR 0016), with no runtime dependency.

## Considered Options

- Writing tokens to the env file under the declared variable: rejected, for exposure and rotation above.
- The OS keychain by default: rejected, `@napi-rs/keyring` is a native addon that can break an `npx` install, and macOS may show an access dialog an agent cannot answer.
- Access token only, sign in again when it expires: rejected, a person would be called back every hour.
- One blocking device-flow call: rejected, as above.
- A write Job Command with `--wait` for the second call: rejected, a job continues through a status command of its own, while `login` repeats itself; `ctx.again` gives a non-job write that `next`.
- `cli-auth` (Logto): rejected, its only release is a beta whose lock waits forever on a stale file, its device flow blocks, and what remains after replacing both is a few dozen lines.
- A browser flow (authorization code with PKCE on a loopback listener): deferred until a CLI needs it. It blocks the agent with nothing to show, can open a browser on a screen nobody watches, and cannot be cancelled; if it returns, only when stdin and stdout are both a TTY.
