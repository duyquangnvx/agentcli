# Sign-in

Status: ready-for-agent

## Why

A CLI that calls an API on a person's behalf needs them to sign in once, from an agent that cannot open a browser on a remote machine and cannot answer a prompt, and then keep working for hours without calling them back. See [ADR 0013](../../docs/adr/0013-sign-in-tokens-behind-a-resource.md), which moves to `accepted` when this lands. Sprint 8 of [the completion map](../completion/map.md). Researched against [Logto's CLI auth article](https://blog.logto.io/cli-authentication-methods) and [`cli-auth`](https://github.com/logto-io/cli-auth).

## Decisions

### Interface

- `agentcli/auth` exports `oauth({ clientId, metadata, scope?, resource?, tokenEnv })`, where `metadata` holds `authorizationEndpoint`, `tokenEndpoint`, `deviceAuthorizationEndpoint` and optional `revocationEndpoint`, and `tokenEnv` names the variable that overrides stored tokens (such as `ACME_TOKEN`).
- It returns `{ login, logout, auth }`: two commands the author places in the tree and a Resource that API commands list in `uses`.
- `src/auth/` imports only the public entry, `node:*` and `cli-auth`, enforced by Biome as for `setup`. `cli-auth` is pinned to an exact version.

### `auth` Resource

- `ctx.auth.token()` returns a valid access token: the `tokenEnv` variable when set, else the stored set, refreshed by `cli-auth`'s `TokenManager` when near expiry, through `ctx.fetch`.
- No token, or a refresh that fails: `AUTH_REQUIRED`, exit 5, hint naming `login`.
- `tokenEnv` is declared as an optional variable on the Resource, so help and `--schema` show it.

### `login`

- `effect: "write"`. Output is a tagged union: `{ state: "pending", userCode, verificationUri, expiresAt, then }` or `{ state: "signed-in" }`.
- Browser flow when the machine has a display: `cli-auth`'s authorization code + PKCE on `127.0.0.1`, the browser opened with the platform's opener. It waits up to `BROWSER_LOGIN_TIMEOUT_S` (300). A browser that fails to open falls back to the device flow.
- Device flow when `SSH_CONNECTION` or `SSH_TTY` is set, on Linux without `DISPLAY` or `WAYLAND_DISPLAY`, or with `--device`:
  - With no pending flow, it requests a device code, stores it in `~/.config/<cli>/device.json` (0600), and returns `pending` at once with `then` set to the same call.
  - With a pending, unexpired flow, it polls the token endpoint (honouring `interval` and `slow_down`, stopping on `ctx.signal`) until approval, then stores the set and returns `signed-in`. An expired flow starts a new one.
  - The device code never appears in argv or output.
- `next` is not used: `login` writes, and `next` never points at a write (ADR 0012).
- Tokens go to `cli-auth`'s `fileStorage` with `fileLock` in `~/.config/<cli>/` (file 0600, folder 0700). An author may pass `keyringStorage` instead.

### `logout`

- `effect: "write"`. Revokes the refresh token when `revocationEndpoint` is set, then clears storage and any pending device flow. Signed out already is success.

### Testing

- A fake RFC 8628 / RFC 7636 server through `RunOptions.fetch`. No real provider yet; the spec says so until one is tried.
- The testkit's checks pass on a fixture CLI using `oauth`.

### Docs

- `docs/how-to/` gains "Sign a person in": `oauth`, placing `login` and `logout`, `uses: { auth }`, what an agent sees at each step, and asking only for the scopes the commands need: `--confirm` guards against a wrong choice, the token's permissions against the rest.

## Out of scope

- Client credentials and token exchange: CI uses the `tokenEnv` variable.
- A real provider until one is chosen.
