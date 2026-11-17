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

### Token store

- Tokens live in `<config folder>/auth/`, the config folder coming from `src/home.ts` (`XDG_CONFIG_HOME` honoured), so tests set it through `RunOptions.env`. The `auth/` folder is 0700, set even when it already exists; `tokens.json` and `device.json` are 0600. Each write goes to a temporary file in the same folder, then is renamed over the old one.
- A lock file in `auth/` guards every read-modify-write of either file. It holds the holder's pid; one whose pid is dead or older than `LOCK_STALE_MS` is taken over. Waiting stops on `ctx.signal` and after `LOCK_WAIT_MS`, failing `UNAVAILABLE`.
- A file that cannot be read or parsed fails `TOKEN_STORE_UNREADABLE` with a fixed message and a hint naming `logout`; a provider response that cannot be parsed fails `AUTH_PROVIDER_INVALID`. Neither carries text from the file, the response or the cause.
- `login` and `logout` share the store internally; they do not `use` `auth`, whose `create` fails while signed out.

### `auth` Resource

- Declares `tokenEnv` as an optional variable, so help and `--schema` show it and ADR 0005 also reads it from the env file (a personal access token may live there; the stored set never does). It declares `AUTH_REQUIRED` (permission, exit 5), `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID` in its `errors`, so every command using it publishes them.
- `create` resolves the token: the `tokenEnv` variable when set, ignoring the store; else the stored set, refreshed under the lock when it nears expiry. A signed-out command fails before `plan`, as `MISSING_ENV` does. `ctx.auth.token()` returns it, refreshing again only in `run` or `apply` for a long call.
- `create`'s refresh runs on a dry run too: "a dry run never writes" covers the command's own effect, not credential upkeep ([resources](../resources/spec.md)).
- Refresh outcomes: `invalid_grant`, or no stored set, fails `AUTH_REQUIRED` with a hint running `login` (`ctx.fail`'s `run`); a lost connection or a 5xx fails `UNAVAILABLE`, since a re-run is safe; an unparseable response fails `AUTH_PROVIDER_INVALID`.
- `ctx.auth.rejected()` returns the `AUTH_REQUIRED` error for a command to throw on the API's 401 and drops the cached access token. Its hint names `login`, or the variable when `tokenEnv` is set.

### `login`

- `effect: "write"`, device flow only. `plan` reads local state and returns `{ step: "start" | "poll" | "signed-in" }`; a dry run never calls the provider.
- Output is a tagged union: `{ state: "pending", userCode, verificationUri, verificationUriComplete?, expiresAt }` or `{ state: "signed-in" }`.
- Already signed in: returns `signed-in` at once; switching account is `logout` then `login`. With `tokenEnv` set, `login` still manages the store, which `auth` ignores.
- With no pending flow, it requests a device code, writes it to `device.json` under the lock, and returns `pending` at once.
- With a pending, unexpired flow, it polls the token endpoint, keeping `interval` and `slow_down` in `device.json`, until approval, `expiresAt` or `DEFAULT_WAIT_S`, whichever comes first. Approved, it stores the set, clears `device.json` and returns `signed-in`. Not yet approved, or cancelled by a signal, it returns `pending` again with the same codes, exit 0. So two concurrent calls share one flow instead of overwriting it.
- A pending result carries `next` naming the same call ([ADR 0012](../../docs/adr/0012-next-continues-a-result.md)): `apply` returns `ctx.again(pending)`, and the framework renders the path. `ctx.again` is a placeholder: [issue 01](issues/01-spike-real-provider.md) decides between it and modelling the waiting `login` as a Job Command.
- `access_denied` fails `LOGIN_DENIED` (failure) and clears `device.json`. `expired_token`, or a flow past `expiresAt`, starts a new flow.
- The device code never appears in argv, stdout or stderr.

### `logout`

- `effect: "write"`. `plan` returns `{ revoke: boolean, clear: boolean }` from local state, with no token in it.
- `apply` revokes the refresh token when `revocationEndpoint` is set, logging a failed revocation, then clears `tokens.json` and `device.json` under the lock. A damaged store is cleared without revoking. Signed out already is success.

### Testing

- A fake device-flow server through `RunOptions.fetch`, shaped on the provider issue 01 tries.
- Concurrency is tested with concurrent `cli.run` calls in one process, and with a lock file left by a dead pid.
- The testkit's checks pass on a fixture CLI using `oauth`.
- An eval task with a fake provider that approves after a delay, scored on whether tokens end up stored and how many calls it took: the two-call flow assumes an agent relays the code and calls again.

### Docs

- `docs/how-to/` gains "Sign in to an API": `oauth`, placing `login` and `logout`, `uses: { auth }`, `ctx.auth.rejected()` on a 401, `tokenEnv` in the environment or the env file, what an agent sees at each step, and asking only for the scopes the commands need: `--confirm` guards against a wrong choice, the token's permissions against the rest.

## Out of scope

- The browser flow (authorization code with PKCE), until a real CLI needs it; it then runs only when stdin and stdout are both a TTY.
- The OS keychain.
- Resource indicators (RFC 8707), until a provider needs them.
- Client credentials and token exchange: CI uses the `tokenEnv` variable.
- Windows: file modes are POSIX.
