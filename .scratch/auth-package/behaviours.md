# Auth package behaviours

This is the acceptance list for the [auth package spec](spec.md). It holds two kinds of lines:

- every checkbox of sign-in issues 02 to 05 (`../sign-in/issues/`), rewritten where the spec changes it;
- this spec's own lines, each linked to the spec.

A slice is done when every line in its groups has a test.

"Fake server" means the `fetch` passed to `cli.run`, implementing RFC 8628, RFC 6749 and RFC 7009 plus a fake API. "Fake clock" means the `clock` passed to `cli.run`. "Fixture" means a CLI written by the test that places `login`, `logout` and `status` and has an `api` command with `uses: { auth }`.

## Kernel (01)

- A write command's `apply` returning `ctx.again(output)` exits 0 with `output` as data and ends stderr with `{"next":{"command":...}}`, the same call built from its input, with no `--dry-run` and no cursor ([spec](spec.md), ctx.again)
- That `next` keeps a flag the call was given and a positional, quoted as the kernel quotes a Command Line ([spec](spec.md), ctx.again)
- The data of `ctx.again` is checked against `output`, and a mismatch fails as any result does ([spec](spec.md), ctx.again)
- On a TTY a result from `ctx.again` ends with `waiting: <command>` ([spec](spec.md), ctx.again)
- A type-level test shows that `again` is absent from a read's Context, from a destructive command, from a write job's `apply` and from `plan` ([spec](spec.md), ctx.again)
- Root help's output contract mentions that `next` may repeat a waiting write ([spec](spec.md), ctx.again)
- `ctx.clock` in `run`, `plan`, `apply` and a Resource's `create` is the clock passed to `cli.run` ([spec](spec.md), ctx.clock)
- The system clock's `now()` is epoch milliseconds, and a Job Command's wait still works on it ([spec](spec.md), ctx.clock)
- `createCli` rejects a `uses` key named `clock` ([spec](spec.md), ctx.clock)
- A Resource's `fail(code, message, { run })` puts `Run: <command line>` in the hint, naming that command's real path in the tree ([spec](spec.md), run on a Resource's fail)
- `DEFAULT_WAIT_S` is exported from the kernel ([spec](spec.md), ctx.clock)

## Package and `auth` from the environment (02)

- With `tokenEnv` set, `ctx.auth.token()` returns it, and also when it is set only in the env file (sign-in 02)
- With `tokenEnv` set, `auth` ignores the store, including a damaged one (sign-in spec, auth Resource)
- Signed out, a command using `auth` fails `AUTH_REQUIRED`, exit 5, before `plan`, with a hint rendering `login`'s real path (sign-in 02)
- `await ctx.auth.rejected(token)` with `tokenEnv` set gives `AUTH_REQUIRED` with a hint naming the variable, and the store is untouched (sign-in 02)
- `--schema` lists `tokenEnv` and the Resource's Error Codes on each command using `auth`: `AUTH_REQUIRED` as permission, `TOKEN_REJECTED` as retryable, and `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID` as failure (sign-in 02)
- `login`, `logout`, `status` and `auth` declare `HOME` and `XDG_CONFIG_HOME` as optional variables, and the store follows them ([spec](spec.md), Interface)
- The kernel and auth tarballs install side by side, type-check a CLI using `oauth` and run its `status` ([spec](spec.md), Testing)

## Store and lock (02)

- A stored Token Set is read by `auth`, and `ctx.auth.token()` returns its access token (sign-in 03)
- `auth/` is 0700, also when it already existed as 0755, and `tokens.json` is 0600 (sign-in 03; [spec](spec.md), Token store)
- Each write uses a temporary name of its own: two concurrent writes leave one whole file and no temporary file behind ([spec](spec.md), Token store)
- A lock file left by a pid that does not exist does not block the next call (sign-in 03)
- A lock older than `LOCK_STALE_MS` is taken over even when its pid exists ([spec](spec.md), Token store)
- Two calls taking over one stale lock at once never both hold it (sign-in 03)
- A held lock fails `TOKEN_STORE_BUSY` (retryable) after `LOCK_WAIT_MS`, and waiting for it stops on cancel (sign-in 03; [spec](spec.md), Author API, slice 02)
- A corrupt `tokens.json` fails `TOKEN_STORE_UNREADABLE` with a hint running `logout`, and none of its content appears on stderr (sign-in 03)
- A Token Set without `expiresAt` is used until rejected (sign-in 04)

## `status` (02)

- `status` reads `signedIn: false` when signed out, and also with only a pending flow (sign-in 05)
- `status` reads `source: "store"` with `expiresAt` for a stored Token Set, and still `signedIn: true` when it is past `expiresAt` (sign-in 05, sign-in spec)
- `status` reads `source: "env"` with `tokenEnv` set, whatever the store holds (sign-in 05)
- `status` sends no request, and nothing it prints holds a token (sign-in 05)
- `status` on a damaged store fails `TOKEN_STORE_UNREADABLE` (sign-in 05)

## `login` (03)

- The first `login` returns `pending` with `userCode`, `verificationUri`, `expiresAt` and `next` naming the same call, and no device code anywhere in stdout or stderr (sign-in 03)
- `verificationUriComplete` appears when the server sends it, and is absent otherwise (sign-in spec, Testing)
- A second `login`, after the fake server approves, returns `signed-in` and stores the Token Set (sign-in 03)
- A second `login` before approval returns `pending` with the same codes once `DEFAULT_WAIT_S` ends on the fake clock, and when cancelled, with exit 0 both times (sign-in 03; [spec](spec.md), login)
- The wait ends at the flow's `expiresAt` when that comes before `DEFAULT_WAIT_S` ([spec](spec.md), login)
- Polls are 5 s apart when the server sends no `interval`, `interval` apart when it does, and 5 s further apart after each `slow_down`, also across calls (sign-in 03)
- Two concurrent first `login` calls request one device code (sign-in 03)
- Two concurrent second `login` calls on one flow both return `signed-in` and store one set, though the fake server answers the later poll with `invalid_grant` (sign-in 03)
- `access_denied` fails `LOGIN_DENIED` and clears the flow; `expired_token` starts a new flow (sign-in 03)
- With a Token Set stored, `login` returns `signed-in` and sends no request (sign-in spec, login)
- A token response without `expires_in` or `refresh_token` is stored, and `auth` uses it (sign-in 03)
- `login --dry-run` returns its `plan`, `{ step }`, and sends no request (sign-in 03)
- An unparseable or non-JSON token response fails `AUTH_PROVIDER_INVALID` without any of its content on stderr (sign-in 03; [spec](spec.md), Provider answers)
- `invalid_client` from the device authorization endpoint fails `AUTH_PROVIDER_INVALID` with `details.error: "invalid_client"` ([spec](spec.md), Provider answers)

## Refresh and rejection (04)

- A Token Set near expiry is refreshed in `create`. A refresh answer with `refresh_token` replaces the stored one, and one without keeps it (sign-in 04)
- `ctx.auth.token()` in `run` refreshes again once the fake clock passes the margin (sign-in spec, auth Resource)
- Two concurrent calls with an expired set send one refresh request, with or without a cached access token (sign-in 04; [spec](spec.md), Token store)
- A refresh during a dry run succeeds, and the command's `plan` still cannot POST (sign-in 04)
- `invalid_grant` fails `AUTH_REQUIRED` with a hint running `login`, and the next `login` starts a new flow instead of answering `signed-in` (sign-in 04)
- An expired set with no refresh token fails the same way (sign-in 04)
- A refresh that cannot connect, or gets a 429 or a 503, fails `UNAVAILABLE`, retryable; another 5xx, or an answer lost mid-way, fails `UNANSWERED`; the set is kept either way (sign-in 04; [spec](spec.md), Author API, slices 03 and 04)
- A command throwing `await ctx.auth.rejected(token)` on a 401 fails `TOKEN_REJECTED`, retryable, and its re-run succeeds with the refreshed token (sign-in 04)
- A second 401 on that refreshed token fails `AUTH_REQUIRED` and clears the set, so that `login` starts a new flow (sign-in 04)
- A rejected token that another call has already replaced fails `TOKEN_REJECTED` without a refresh (sign-in spec, A token the API rejects)
- Two concurrent calls rejected with the same token send one refresh request (sign-in 04)
- Two requests of one call rejected with the same token send one refresh, and the second `rejected(token)` leaves the new set ([spec](spec.md), Author API, slice 04)
- A token whose lifetime is under the margin is refreshed once per call, not on every `token()`, and an API that rejects every such token ends at `AUTH_REQUIRED` by the second rejection ([spec](spec.md), Author API, slice 04)
- `token()` never clears the store: a set that expires during a dry run's `plan`, without a refresh token, fails `AUTH_REQUIRED` and stays in `tokens.json` ([spec](spec.md), Author API, slice 04)

## `logout`, conformance and docs (05)

- `logout --dry-run` returns `{ revoke, clear }` and sends no request (sign-in 05)
- `logout` revokes the refresh token with `token_type_hint` and clears both files. Run twice, it succeeds twice (sign-in 05)
- With no refresh token stored, `logout` revokes the access token (sign-in 05)
- Without `revocationEndpoint`, `logout` only clears (sign-in spec, logout)
- A failed revocation is logged and the store is still cleared. A damaged store is cleared without revoking (sign-in 05)
- The fixture, spawned, passes `checkConformance` with no `skip` ([spec](spec.md), Testing)
- The how-to "Sign in to an API" exists and is linked from the docs index ([spec](spec.md), Docs and ADR)
