---
status: proposed
---

# Sign-in tokens live in a file the CLI owns, read through a Resource

`agentcli/auth` signs a person in with OAuth and keeps the token set (access, refresh, expiry) in `~/.config/<cli>/` with mode 0600 under a file lock, never in the environment or the env file of ADR 0005. Commands get a token from the `auth` Resource (ADR 0011), which refreshes it when it nears expiry; a token variable set in the environment still wins, for CI and personal access tokens. A long-lived token in the environment is visible to every child process, the agent's included, and a refresh token rotates on each use, which an env file meant for an operator's hand-written values cannot hold safely. The lock matters because agents run commands in parallel, and two refreshes with one single-use refresh token sign the person out.

On a machine with a display, `login` opens the browser (authorization code with PKCE on a loopback listener). Over SSH, without a display, or with `--device`, it uses the device flow in two calls: the first returns the user code and URL at once and stores the device code, the second waits for approval. One blocking call would hide the code from the agent until the harness backgrounds it two minutes later, while the person waits.

Token refresh, storage, locking and the browser flow come from `cli-auth` (Logto, MIT, no runtime dependencies), pinned to an exact version and used only inside `src/auth/`. Its device flow runs as one blocking call, so the two-call flow is ours.

## Considered Options

- Writing tokens to the env file under the declared variable: rejected, for exposure and rotation above.
- The OS keychain by default: rejected, `@napi-rs/keyring` is a native addon that can break an `npx` install, and macOS may show an access dialog an agent cannot answer. An author may still opt in.
- Access token only, sign in again when it expires: rejected, a person would be called back every hour.
- One blocking device-flow call: rejected, as above.
- Vendoring `cli-auth`: rejected while it is maintained; we would own refresh and locking.
