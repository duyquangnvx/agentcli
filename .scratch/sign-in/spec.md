# Sign-in

Status: ready-for-agent

Built by [the auth package spec](../auth-package/spec.md), which ports it onto the rewritten kernel as `@duyquangnvx/agentcli-auth` and records where the port departs from it.

## Why

A CLI that calls an API on the Operator's behalf needs them to sign in once, from an agent that cannot open a browser on a remote machine and cannot answer a prompt, and then keep working for hours without calling them back. See [ADR 0013](../../docs/adr/0013-sign-in-tokens-behind-a-resource.md), which moves to `accepted` when this lands. Sprint 8 of [the completion map](../completion/map.md). Researched against [Logto's CLI auth article](https://blog.logto.io/cli-authentication-methods).

## Decisions

### Standards

- The design follows the published RFCs, not a provider: the device authorization grant ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)) for a public client, token and refresh responses ([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749) §5 and §6), bearer errors ([RFC 6750](https://www.rfc-editor.org/rfc/rfc6750) §3.1) and revocation ([RFC 7009](https://www.rfc-editor.org/rfc/rfc7009)). A provider that departs from them is not supported.
- The fake server in tests implements these RFCs. [Issue 06](issues/06-check-a-real-provider.md) checks a real provider against the result before the how-to is written.

### Interface

- `agentcli/auth` exports `oauth({ clientId, metadata, scope?, tokenEnv })`. `metadata` holds `tokenEndpoint`, `deviceAuthorizationEndpoint` and optional `revocationEndpoint`, the RFC 8414 / RFC 8628 §4 metadata names in camelCase, so an author copies them from a provider's `.well-known/oauth-authorization-server` when it has one. Discovery is not fetched: many providers publish none. `tokenEnv` names the variable that overrides stored tokens (such as `ACME_TOKEN`).
- It returns `{ login, logout, status, auth }`: three commands the author places in the tree and a Resource that API commands list in `uses`.
- `src/auth/` imports only the public entry, `node:*` and the internal `src/home.ts`, enforced by Biome as for `setup`. It has no dependencies: the token store, the lock and the device flow are ours.

### Token store

- Tokens live in `<config folder>/auth/`, the config folder coming from `src/home.ts` (`XDG_CONFIG_HOME` honoured), so tests set it through `RunOptions.env`. The `auth/` folder is 0700, set even when it already exists; `tokens.json` and `device.json` are 0600. Each write goes to a temporary file in the same folder, then is renamed over the old one.
- The stored set is `{ accessToken, expiresAt?, refreshToken?, afterRejection }`. `expires_in` and `refresh_token` are optional in RFC 6749 §5.1: without `expiresAt` the token is used until the API rejects it, and without `refreshToken` a rejected or expired token means signing in again.
- A lock file in `auth/` guards every read-modify-write of either file, and every write reads the file again after taking the lock. Taking it is an exclusive create (`O_EXCL`) of a file holding the holder's pid and start time.
- A lock whose pid is dead, or older than `LOCK_STALE_MS` (60 000), is taken over by renaming it aside, then creating anew with `O_EXCL`; of two processes taking over at once, only one create succeeds. `LOCK_STALE_MS` is twice `ctx.fetch`'s default deadline (30 s), so a live holder mid-refresh is never taken over.
- Waiting polls every `LOCK_POLL_MS` (50) and stops on `ctx.signal` and after `LOCK_WAIT_MS` (45 000, longer than one refresh), failing `UNAVAILABLE`.
- A file that cannot be read or parsed fails `TOKEN_STORE_UNREADABLE` (failure) with a fixed message and a hint running `logout`; a provider response that cannot be parsed fails `AUTH_PROVIDER_INVALID` (failure). Neither carries text from the file, the response or the cause.
- `login`, `logout` and `status` share the store internally; they do not `use` `auth`, whose `create` fails while signed out.

### `auth` Resource

- Declares `tokenEnv` as an optional variable, so help and `--schema` show it and ADR 0005 also reads it from the env file (a personal access token may live there; the stored set never does). It declares `AUTH_REQUIRED` (permission, exit 5), `TOKEN_REJECTED` (retryable), `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID` in its `errors`, so every command using it publishes them.
- `create` resolves the token: the `tokenEnv` variable when set, ignoring the store; else the stored set, refreshed under the lock when it is within `REFRESH_MARGIN_S` (60) of `expiresAt`. A signed-out command fails before `plan`, as `MISSING_ENV` does. `ctx.auth.token()` returns it, refreshing again only in `run` or `apply` for a long call.
- `create`'s refresh runs on a dry run too: "a dry run never writes" covers the command's own effect, not credential upkeep ([resources](../resources/spec.md)).
- A refresh sends `grant_type=refresh_token` and stores the answer with `afterRejection: false`. A response without `refresh_token` keeps the stored one; one with it replaces it (RFC 6749 §6).
- Refresh outcomes:
  - `invalid_grant`, an expired set with no refresh token, or no stored set: the set is cleared under the lock, and the call fails `AUTH_REQUIRED` with a hint running `login` (`ctx.fail`'s `run`). Clearing it is what lets that `login` start a new flow instead of answering `signed-in`.
  - A lost connection or a 5xx: `UNAVAILABLE`, the set kept. The refresh may be an Unanswered Request: if the provider rotated the refresh token before the answer was lost, the re-run gets `invalid_grant` and ends at `AUTH_REQUIRED` as above.
  - An unparseable response: `AUTH_PROVIDER_INVALID`.

### A token the API rejects

- `await ctx.auth.rejected()` returns the error for a command to throw on the API's 401, which RFC 6750 §3.1 gives an expired or revoked access token. A 403 is the API's own error: a missing scope is not fixed by signing in again with the same scopes.
- With `tokenEnv` set: `AUTH_REQUIRED`, the hint naming the variable; the store is untouched.
- Otherwise, under the lock, after reading the set again:
  - The stored access token is no longer the rejected one (another call refreshed): `TOKEN_REJECTED`.
  - The set came from a refresh after a rejection (`afterRejection`), or has no refresh token: the set is cleared and the call fails `AUTH_REQUIRED` with a hint running `login`. A token the API rejects twice in a row is revoked or never valid, and a third run would loop.
  - Otherwise it refreshes now, with the outcomes above, stores the answer with `afterRejection: true`, and returns `TOKEN_REJECTED`.
- `TOKEN_REJECTED` is retryable: the API refused the request before acting on it, and a re-run's `create` picks up the stored token. The framework does not resend the author's request itself.

### `login`

- `effect: "write"`, device flow only. `plan` reads local state and returns `{ step: "start" | "poll" | "signed-in" }`; a dry run never calls the provider.
- Output is a tagged union: `{ state: "pending", userCode, verificationUri, verificationUriComplete?, expiresAt }` or `{ state: "signed-in" }`.
- With a stored set: returns `signed-in` at once; switching account is `logout` then `login`. A set the provider no longer accepts has already been cleared by `auth` (above), so it does not count. With `tokenEnv` set, `login` still manages the store, which `auth` ignores.
- With no pending flow, it requests a device code, writes it to `device.json` under the lock, and returns `pending` at once.
- With a pending, unexpired flow, it polls the token endpoint with `grant_type=urn:ietf:params:oauth:grant-type:device_code` until a final answer, `expiresAt` or `DEFAULT_WAIT_S`, whichever comes first. It waits `interval` seconds between polls, 5 when the provider sent none, and adds 5 to it for this and every later poll on `slow_down` (RFC 8628 §3.2, §3.5), keeping it in `device.json`. Not yet approved, or cancelled by a signal, it returns `pending` again with the same codes, exit 0. Polling holds no lock, so two concurrent calls share one flow instead of overwriting it.
- Every final answer is acted on under the lock, after reading both files again, because a concurrent `login` polling the same flow may have finished first:
  - A set already in `tokens.json`: returns `signed-in`, discarding any set this call received.
  - Approved: stores the set, clears `device.json`, returns `signed-in`.
  - `access_denied`: clears `device.json`, fails `LOGIN_DENIED` (failure).
  - `expired_token`, `invalid_grant`, or a flow past `expiresAt`: if `device.json` already holds a different flow, returns `pending` for it; else starts a new flow.
- A pending result carries `next` naming the same call ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)), so the framework renders the path. How `apply` hands it back, `ctx.again(pending)` or a write Job Command with `--wait`, is [issue 01](issues/01-how-login-continues.md).
- The device code never appears in argv, stdout or stderr.

### `logout`

- `effect: "write"`. `plan` returns `{ revoke: boolean, clear: boolean }` from local state, with no token in it.
- `apply` revokes the refresh token, or the access token when there is none, when `revocationEndpoint` is set (RFC 7009, with `token_type_hint`), logging a failed revocation, then clears `tokens.json` and `device.json` under the lock. A damaged store is cleared without revoking. Signed out already is success.
- A `login` already polling when `logout` runs may still store its set on approval; `logout` again signs out.

### `status`

An agent checks whether it is signed in, and which token a command will send, without `login`, which starts a flow when signed out. Running against the wrong identity is a correct command with the wrong effect.

- `effect: "read"`. It declares `tokenEnv` as `auth` does and reads only local state: it never calls the provider or refreshes, so it never fails on a lost connection.
- Output is a tagged union, never holding a token: `{ signedIn: false }` or `{ signedIn: true, source: "env" | "store", expiresAt? }`. With the `tokenEnv` variable set, `source` is `"env"` whatever the store holds, since `auth` ignores the store then.
- A stored set past `expiresAt` still reads `signedIn: true` with its `expiresAt`: whether it refreshes shows on the next command using `auth`. A pending flow alone reads `signedIn: false`.
- A damaged store fails `TOKEN_STORE_UNREADABLE`, as `auth` does.

### Testing

- A fake RFC 8628 / RFC 6749 server through `RunOptions.fetch`, covering the optional fields both ways: with and without `interval`, `expires_in`, `refresh_token` in a refresh answer, and `verification_uri_complete`.
- Concurrency is tested with concurrent `cli.run` calls in one process, and with a lock file left by a dead pid.
- The testkit's checks pass on a fixture CLI using `oauth`.
- An eval task with a fake provider that approves after a delay, scored on whether tokens end up stored and how many calls it took: the two-call flow assumes an agent relays the code and calls again. The example CLI gains `login`, `logout` and `status` against a fake provider the harness starts as its own process.

### Docs

- `docs/how-to/` gains "Sign in to an API": `oauth`, placing `login`, `logout` and `status`, `uses: { auth }`, `await ctx.auth.rejected()` on a 401, `tokenEnv` in the environment or the env file, what an agent sees at each step, and asking only for the scopes the commands need: `--confirm` guards against a wrong choice, the token's permissions against the rest.

## Out of scope

- The browser flow (authorization code with PKCE), until a real CLI needs it; it then runs only when stdin and stdout are both a TTY.
- Fetching RFC 8414 discovery.
- The OS keychain.
- Resource indicators (RFC 8707), until a provider needs them.
- Client credentials and token exchange: CI uses the `tokenEnv` variable.
- Windows guarantees: the store writes the same files, but file modes are POSIX, so on Windows the files rely on the user profile's ACL, and no test runs there.
