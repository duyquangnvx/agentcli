# Sign-in

Status: needs-info

## Why

A CLI that calls an API on the Operator's behalf needs them to sign in once, from an agent that cannot open a browser on a remote machine and cannot answer a prompt, and then keep working for hours without calling them back. See [ADR 0013](../../docs/adr/0013-sign-in-tokens-behind-a-resource.md), which moves to `accepted` when this lands. Sprint 8 of [the completion map](../completion/map.md). Researched against [Logto's CLI auth article](https://blog.logto.io/cli-authentication-methods).

Needs info: no real provider has been tried. [Issue 01](issues/01-spike-real-provider.md) signs in to one and settles the interface below; the RFC 8628 details here are the starting point, not settled.

## Decisions

### Interface

- `agentcli/auth` exports `oauth({ clientId, metadata, scope?, tokenEnv })`, where `metadata` holds `tokenEndpoint`, `deviceAuthorizationEndpoint` and optional `revocationEndpoint`, and `tokenEnv` names the variable that overrides stored tokens (such as `ACME_TOKEN`).
- It returns `{ login, logout, auth }`: two commands the author places in the tree and a Resource that API commands list in `uses`.
- `src/auth/` imports only the public entry, `node:*` and the internal `src/home.ts`, enforced by Biome as for `setup`. It has no dependencies: the token store, the lock and the device flow are ours.
- Only RFC 8628 providers. A provider that departs from it (Facebook Login for Devices polls its own endpoint, authenticates with `app_id|client_token` and answers with `error_subcode`) needs an adapter, decided separately once a CLI needs it.

### Token store

- Tokens live in `<config folder>/auth/`, the config folder coming from `src/home.ts` (`XDG_CONFIG_HOME` honoured), so tests set it through `RunOptions.env`. The `auth/` folder is 0700, set even when it already exists; `tokens.json` and `device.json` are 0600. Each write goes to a temporary file in the same folder, then is renamed over the old one.
- The stored set is `{ accessToken, expiresAt, refreshToken? }`: a provider may issue no refresh token, and the set then lasts until `expiresAt`.
- A lock file in `auth/` guards every read-modify-write of either file, and every write reads the file again after taking the lock. Taking it is an exclusive create (`O_EXCL`) of a file holding the holder's pid and start time.
- A lock whose pid is dead, or older than `LOCK_STALE_MS` (60 000), is taken over by renaming it aside, then creating anew with `O_EXCL`; of two processes taking over at once, only one create succeeds. `LOCK_STALE_MS` is twice `ctx.fetch`'s default deadline (30 s), so a live holder mid-refresh is never taken over.
- Waiting polls every `LOCK_POLL_MS` (50) and stops on `ctx.signal` and after `LOCK_WAIT_MS` (45 000, longer than one refresh), failing `UNAVAILABLE`.
- A file that cannot be read or parsed fails `TOKEN_STORE_UNREADABLE` (failure) with a fixed message and a hint running `logout`; a provider response that cannot be parsed fails `AUTH_PROVIDER_INVALID` (failure). Neither carries text from the file, the response or the cause.
- `login` and `logout` share the store internally; they do not `use` `auth`, whose `create` fails while signed out.

### `auth` Resource

- Declares `tokenEnv` as an optional variable, so help and `--schema` show it and ADR 0005 also reads it from the env file (a personal access token may live there; the stored set never does). It declares `AUTH_REQUIRED` (permission, exit 5), `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID` in its `errors`, so every command using it publishes them.
- `create` resolves the token: the `tokenEnv` variable when set, ignoring the store; else the stored set, refreshed under the lock when it is within `REFRESH_MARGIN_S` (60) of `expiresAt`. A signed-out command fails before `plan`, as `MISSING_ENV` does. `ctx.auth.token()` returns it, refreshing again only in `run` or `apply` for a long call.
- `create`'s refresh runs on a dry run too: "a dry run never writes" covers the command's own effect, not credential upkeep ([resources](../resources/spec.md)).
- Refresh outcomes:
  - `invalid_grant`, an expired set with no refresh token, or no stored set: the set is cleared under the lock, and the call fails `AUTH_REQUIRED` with a hint running `login` (`ctx.fail`'s `run`). Clearing it is what lets that `login` start a new flow instead of answering `signed-in`.
  - A lost connection or a 5xx: `UNAVAILABLE`, the set kept. The refresh may be an Unanswered Request: if the provider rotated the refresh token before the answer was lost, the re-run gets `invalid_grant` and ends at `AUTH_REQUIRED` as above.
  - An unparseable response: `AUTH_PROVIDER_INVALID`.
- `ctx.auth.rejected()` returns the `AUTH_REQUIRED` error for a command to throw on the API's 401. Without `tokenEnv`, it clears the stored set under the lock if its access token is still the one rejected (a concurrent call may have stored a newer one), and the hint runs `login`. Since `create` refreshes before expiry, a 401 means revocation or missing scopes, which only a new sign-in fixes. With `tokenEnv` set, the store is untouched and the hint names the variable.

### `login`

- `effect: "write"`, device flow only. `plan` reads local state and returns `{ step: "start" | "poll" | "signed-in" }`; a dry run never calls the provider.
- Output is a tagged union: `{ state: "pending", userCode, verificationUri, verificationUriComplete?, expiresAt }` or `{ state: "signed-in" }`.
- With a stored set: returns `signed-in` at once; switching account is `logout` then `login`. A set the provider no longer accepts has already been cleared by `auth` (above), so it does not count. With `tokenEnv` set, `login` still manages the store, which `auth` ignores.
- With no pending flow, it requests a device code, writes it to `device.json` under the lock, and returns `pending` at once.
- With a pending, unexpired flow, it polls the token endpoint, keeping `interval` and `slow_down` in `device.json`, until a final answer, `expiresAt` or `DEFAULT_WAIT_S`, whichever comes first. Not yet approved, or cancelled by a signal, it returns `pending` again with the same codes, exit 0. Polling holds no lock, so two concurrent calls share one flow instead of overwriting it.
- Every final answer is acted on under the lock, after reading both files again, because a concurrent `login` polling the same flow may have finished first:
  - A set already in `tokens.json`: returns `signed-in`, discarding any set this call received.
  - Approved: stores the set, clears `device.json`, returns `signed-in`.
  - `access_denied`: clears `device.json`, fails `LOGIN_DENIED` (failure).
  - `expired_token`, `invalid_grant`, or a flow past `expiresAt`: if `device.json` already holds a different flow, returns `pending` for it; else starts a new flow.
- A pending result carries `next` naming the same call ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)): `apply` returns `ctx.again(pending)`, and the framework renders the path. `ctx.again` is a placeholder: [issue 01](issues/01-spike-real-provider.md) decides between it and modelling the waiting `login` as a write Job Command, which also gives `login` `--wait`.
- The device code never appears in argv, stdout or stderr.

### `logout`

- `effect: "write"`. `plan` returns `{ revoke: boolean, clear: boolean }` from local state, with no token in it.
- `apply` revokes the refresh token, or the access token when there is none, when `revocationEndpoint` is set, logging a failed revocation, then clears `tokens.json` and `device.json` under the lock. A damaged store is cleared without revoking. Signed out already is success.
- A `login` already polling when `logout` runs may still store its set on approval; `logout` again signs out.

### Testing

- A fake device-flow server through `RunOptions.fetch`, shaped on the provider issue 01 tries.
- Concurrency is tested with concurrent `cli.run` calls in one process, and with a lock file left by a dead pid.
- The testkit's checks pass on a fixture CLI using `oauth`.
- An eval task with a fake provider that approves after a delay, scored on whether tokens end up stored and how many calls it took: the two-call flow assumes an agent relays the code and calls again. The example CLI gains `login` and `logout` against a fake provider the harness starts as its own process.

### Docs

- `docs/how-to/` gains "Sign in to an API": `oauth`, placing `login` and `logout`, `uses: { auth }`, `ctx.auth.rejected()` on a 401, `tokenEnv` in the environment or the env file, what an agent sees at each step, and asking only for the scopes the commands need: `--confirm` guards against a wrong choice, the token's permissions against the rest.

## Out of scope

- The browser flow (authorization code with PKCE), until a real CLI needs it; it then runs only when stdin and stdout are both a TTY.
- The OS keychain.
- Resource indicators (RFC 8707), until a provider needs them.
- Client credentials and token exchange: CI uses the `tokenEnv` variable.
- Providers outside RFC 8628, such as Facebook Login for Devices, until a CLI needs one.
- Windows guarantees: the store writes the same files, but file modes are POSIX, so on Windows the files rely on the user profile's ACL, and no test runs there.
