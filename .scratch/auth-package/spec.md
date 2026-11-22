# Auth package

Status: resolved

This spec ports sign-in onto the rewritten kernel as a sibling package, `@duyquangnvx/agentcli-auth`. The design was grilled on 2026-11-20. Domain terms are defined in [GLOSSARY.md](../../GLOSSARY.md); design vocabulary comes from the `codebase-design` skill.

Fixed inputs, not reopened:

- the [sign-in spec](../sign-in/spec.md);
- ADRs 0001, 0005, 0011, 0012, 0013 (amended by this spec) and 0015.

This spec records only where the port departs from those inputs, the kernel changes it needs, and the slices. Where it is silent, the sign-in spec holds.

## Problem Statement

An Author whose CLI calls an API on the Operator's behalf has no way to sign the Operator in. Writing it by hand is hard in exactly the ways an agent trips over:

- The agent cannot open a browser on a remote machine, and cannot answer a prompt.
- One blocking sign-in call hides the code the Operator must type until the call ends.
- Agents run commands in parallel. Two refreshes that use one single-use refresh token sign the Operator out.
- A lock left behind by a killed process blocks every later call.
- A token kept in the environment is visible to every child process.

The kernel rewrite deleted the sign-in design's only home, the `agentcli/auth` subpath, before any of it was built. The question of how a waiting `login` continues ([sign-in issue 01](../sign-in/issues/01-how-login-continues.md)) was never answered.

## Solution

`@duyquangnvx/agentcli-auth` exports `oauth({ clientId, metadata, scope?, tokenEnv })`. It returns three commands, `login`, `logout` and `status`, which the Author places in the tree, and an `auth` Resource that API commands list in `uses`.

Sign-in uses the OAuth device flow and takes two calls:

1. The first `login` returns the code and the URL at once.
2. The agent passes them to the Operator and runs the `next` the result names. That call waits for approval.

The Token Set lives in a file the CLI owns, behind a lock. `ctx.auth.token()` hands commands a fresh access token. `await ctx.auth.rejected(token)` turns an API's 401 into a retryable failure, or into a request to sign in again.

The kernel gains three small members:

- `ctx.again`, so a write command can hand back a result that continues;
- `ctx.clock`, so waits and expiry run on a fake clock in tests;
- a `run` option on a Resource's `fail`, so a hint can name `login` wherever the Author placed it.

## User Stories

Author: a coding agent writing a CLI on agentcli. Caller: a coding agent running that CLI. Operator: the person who signs in.

### Signing in

1. As an Author, I want `oauth({ clientId, metadata, scope?, tokenEnv })` to give me `login`, `logout`, `status` and `auth`, so that sign-in is a few lines in my CLI.
2. As an Author, I want to copy `metadata` from a provider's `.well-known/oauth-authorization-server` by its RFC names in camelCase, so that I do not translate field names.
3. As an Author, I want to place `login`, `logout` and `status` anywhere in my tree, so that they fit my CLI's shape (`acme login` or `acme auth login`).
4. As a Caller, I want the first `login` to return the user code, the verification URL and its expiry at once, so that I can pass them to the Operator straight away.
5. As a Caller, I want a pending `login` to end stderr with `next` naming the same call, so that I know exactly what to run after relaying the code.
6. As a Caller, I want the second `login` to wait for approval itself, polling at the provider's pace, so that I make one call instead of many.
7. As a Caller, I want that wait to end after the default wait, or when I cancel it, with `pending` and the same codes and exit 0, so that I can call again without starting over.
8. As a Caller, I want `login` to return `signed-in` at once when a Token Set is already stored, so that calling it is always safe.
9. As a Caller, I want a denied sign-in to fail `LOGIN_DENIED`, so that I stop and tell the Operator.
10. As a Caller, I want an expired device code to start a new flow, so that a slow Operator is never stuck.
11. As a Caller, I want two `login` calls at once to share one flow, so that the Operator never gets two codes.
12. As a Caller, I want `login --dry-run` to tell me what it would do without calling the provider, so that I can look before acting.
13. As an Operator, I want the device code never printed, so that only the short user code leaves the machine.
14. As a Caller, on a TTY, I want a pending `login` to end with `waiting: <command>`, so that a person reading it knows what to run.

### Using the token

15. As an Author, I want `uses: { auth }` on an API command and `await ctx.auth.token()` in it, so that every request carries a fresh access token.
16. As an Author, I want a token near expiry refreshed before `plan` runs, so that a dry run sees the API as the real call will.
17. As an Author, I want `throw await ctx.auth.rejected(token)` on the API's 401, so that one line turns an expired or revoked token into the right failure.
18. As a Caller, I want a rejected token to fail `TOKEN_REJECTED`, retryable, after the store was refreshed, so that re-running the call just works.
19. As a Caller, I want a token rejected twice in a row to fail `AUTH_REQUIRED` with a hint running `login`, so that I never loop on a revoked token.
20. As a Caller, I want a command using `auth` while signed out to fail `AUTH_REQUIRED`, exit 5, before `plan`, with a hint naming `login`'s real path, so that I know the one call that fixes it.
21. As an Operator, I want to set the `tokenEnv` variable, in the environment or the env file, to use a personal access token or a CI token, so that no sign-in is needed there.
22. As a Caller, I want `--schema` and help of every command using `auth` to list `tokenEnv` and the auth Error Codes, so that I know every failure up front.
23. As an Operator, I want refresh to survive a lost connection with the Token Set kept, so that a network blip does not sign me out.
24. As an Operator, I want concurrent calls to send one refresh, so that a rotating refresh token never signs me out.

### The store

25. As an Operator, I want the Token Set in my config folder, at mode 0600 in a folder of mode 0700, so that other users cannot read it.
26. As an Operator, I want that mode set even on a folder that already existed with looser rights, so that a past mistake does not leak tokens.
27. As an Operator, I want every write to replace the file in one rename, from a temporary file of its own, so that a crash or a concurrent write never leaves half a file.
28. As an Operator, I want a lock left by a killed process taken over, so that a crash never blocks every later call.
29. As a Caller, I want waiting for a held lock to end after a bound, or when I cancel, failing `UNAVAILABLE`, so that a call never hangs.
30. As a Caller, I want a damaged store to fail `TOKEN_STORE_UNREADABLE` with a hint running `logout`, and with none of the file's content, so that I can recover without leaking a token.
31. As a Caller, I want a provider answer I cannot use, a non-JSON body included, to fail `AUTH_PROVIDER_INVALID`, so that a provider fault is named and not a crash.

### Signing out and checking

32. As a Caller, I want `logout` to revoke the token when the provider supports it, then clear the store, so that a leaked token stops working.
33. As a Caller, I want `logout` to succeed when already signed out, so that it is safe to repeat.
34. As a Caller, I want a failed revocation logged and the store still cleared, so that signing out always works locally.
35. As a Caller, I want `logout --dry-run` to say whether it would revoke and clear, so that I can look before acting.
36. As a Caller, I want `status` to say whether I am signed in, and whether the token comes from the environment or the store, without calling the provider, so that I check identity before acting and never fail on a lost connection.
37. As a Caller, I want nothing `status`, `login` or `logout` prints to hold a token, so that my transcript never leaks one.

### Kernel

38. As an Author, I want `ctx.again(output)` in a write command's `apply`, so that a result can continue with the same call, `next` rendered by the framework.
39. As an Author, I want `ctx.clock` in commands and Resources, so that waits and expiry use the clock `cli.run` was given and tests run instantly.
40. As an Author, I want a Resource's `fail` to take `run`, so that a Resource's hint can name a command by its definition, as a command's can.

### Building agentcli

41. As a Maintainer, I want a fixture CLI using `oauth` to pass `checkConformance` with nothing skipped, so that auth keeps the Contract from outside.
42. As a Maintainer, I want `test:pack` to install the kernel and auth tarballs side by side and run a CLI using `oauth`, so that the published pair works.
43. As a Maintainer, I want auth versioned and released with the kernel, so that the pair always matches.
44. As an Author, I want a how-to "Sign in to an API", so that I wire it up right the first time.

## Implementation Decisions

### Package

- `@duyquangnvx/agentcli-auth` lives in `packages/auth`. It has the kernel and zod as peerDependencies, and the build config and `source` export condition setup uses. It imports only the kernel's public entry, `zod` and `node:` builtins. It has no runtime dependency: the token store, the lock and the device flow are ours.
- It is versioned with the kernel and released with it, beside setup and testkit. The root typecheck covers its build config.
- The sign-in spec's Biome boundary rules are dropped: the package boundary enforces them (ADR 0015).
- zod validates every provider response and every file the store reads, since both are external input.

### Interface

- `oauth({ clientId, metadata, scope?, tokenEnv }) → { login, logout, status, auth }`, as in the sign-in spec.
- The store's folder is `configDir(ctx.cli, ctx.env)/auth/`. `login`, `logout`, `status` and `auth` each declare `HOME` and `XDG_CONFIG_HOME` as optional variables, as setup does, so a test points them at a scratch folder through `cli.run`'s `env`.

### Kernel change: `ctx.again`

- `ctx.again(output)` is on the Context of `apply` for a `write` command that is not a Job Command. Returning it makes the data `output`, checked against `output` like any result, and the call ends with exit 0 and a Next Line.
- The kernel builds `next.command` from the call's own input, the way it builds a job's status call, with no `--dry-run`. It carries no cursor.
- On a TTY the line reads `waiting: <command>`, not a job's `still running:`. Root help's output contract says that `next` may also repeat a write that is still waiting.
- `Again` is nominal, like `Resume`: only `ctx.again` makes one. `again` is already a reserved `uses` key.
- `destructive` commands and Job Commands do not get it. A destructive repeat would have to carry `--confirm`, and a job already continues through `resume`. No command needs either.

### Kernel change: `ctx.clock`

- `ctx.clock`, the `Clock` `{ now(), sleep(ms, signal) }`, is on every command's Context and on the ResourceContext. It is the clock `cli.run` was given, and the system clock under `main`. `clock` joins the reserved `uses` keys.
- `Clock.now()` returns milliseconds since the Unix epoch, and the system clock reads `Date.now()`. Today it reads `performance.now()`, which only works within one process. A Token Set's expiry is written by one process and read by another. A job's wait only measures differences, so it is unaffected.
- The kernel exports `DEFAULT_WAIT_S`, so that `login`'s wait is the job wait and not a copy of it.

### Kernel change: `run` on a Resource's `fail`

- The ResourceContext's `fail` takes `run: { command, input }`, as a command's `ctx.fail` does, and renders `Run: <command line>` into the hint.
- `auth` uses it for every `AUTH_REQUIRED` hint and every `TOKEN_STORE_UNREADABLE` hint. That `fail` is captured in `create`, so that `rejected()` can use it during `run` or `apply`.

### `login`

- `apply` returns `ctx.again(pending)` for a pending result and plain `{ state: "signed-in" }` otherwise. This answers [sign-in issue 01](../sign-in/issues/01-how-login-continues.md).
- `login` has no `--wait`. It polls for at most `DEFAULT_WAIT_S` or until the flow expires, whichever comes first. Each sleep is `ctx.clock.sleep`, which ends when the call is cancelled. A cancelled wait returns `pending`, exit 0, inside the kernel's grace.
- The `interval` and `slow_down` rules hold as in the sign-in spec, measured on `ctx.clock`.

### Token store and lock

- Each write goes to a temporary file whose name is unique to that write, in the same folder, and is then renamed over the old file. A fixed temporary name would let two writers clobber each other.
- The `auth/` folder is created at 0700 and also chmodded to 0700 when it already exists. `tokens.json` and `device.json` are 0600.
- The lock file holds the holder's `pid` and the time it was taken, by `ctx.clock`. The sign-in spec's process start time is dropped, because no portable way reads another process's start time.
- A lock is stale when its pid no longer exists, or when it is older than `LOCK_STALE_MS`. A pid exists when `process.kill(pid, 0)` succeeds or fails with `EPERM`. The age bound covers a pid that was reused.
- Every refresh runs under the lock, after the Token Set is read again: in `create`, in `token()` and in `rejected()`, whether or not an access token is cached.
- `expiresAt` is stored as epoch milliseconds from `ctx.clock.now()` plus `expires_in`. A response without `expires_in` stores no `expiresAt`.

### Provider answers

- A provider may send its OAuth errors with 200 instead of RFC 6749's 400, as GitHub does: a 200 whose JSON body has a string `error` and no `access_token` is read as that error, at the device authorization, polling and refresh requests alike.
- A few codes a provider documents in place of a registered one are read as that code: GitHub's `bad_refresh_token` as `invalid_grant` (the set is cleared and the call fails `AUTH_REQUIRED`), and `token_expired`, `incorrect_device_code` and `bad_verification_code` as `expired_token` (a new flow). `details.error` carries the registered code. GitHub's `device_flow_disabled` and `incorrect_client_credentials` fail `AUTH_PROVIDER_INVALID` with a fixed hint to check the client ID and that Device Flow is enabled on the app; the hint quotes nothing from the answer. On the refresh grant only, `incorrect_client_credentials` is read as `invalid_grant`: GitHub answers a refresh token already rotated away with it (measured 2026-11-22).
- A provider may answer a device code another poller already redeemed with `slow_down` on every poll, as GitHub does (measured 2026-11-22), never `invalid_grant`. So `login`, on `authorization_pending` and `slow_down`, first checks under the lock whether a Token Set is stored; if one is, it clears the flow and returns `signed-in`.
- A response body that is not JSON, or that is JSON of the wrong shape, fails `AUTH_PROVIDER_INVALID`. So does an OAuth error the flow has no rule for, such as `invalid_client` or `invalid_scope`. Its `details.error` holds the RFC 6749 error code when the code is made only of the characters RFC 6749 allows. Neither the message nor the details carry any other text from the response.
- A 5xx answer from the token endpoint fails `UNAVAILABLE`, and the Token Set is kept. A connection lost or a deadline missed fails as `ctx.fetch` already fails, `UNAVAILABLE` or `UNANSWERED`.

### Example and eval

- The example `todo` CLI does not gain auth, because it calls no API.
- `examples/github`, `gh-agent`, is the example that signs in: to GitHub, the real provider [sign-in issue 06](../sign-in/issues/06-check-a-real-provider.md) checks (slice 07).
- A fixture CLI in the auth package's tests places `login`, `logout` and `status`, and an API command with `uses: { auth }`. That command calls a fake API, which answers 401 to a token the test revoked.
- The eval task for the two-call flow moves to the eval package.

### Docs and ADR

- A how-to, "Sign in to an API", goes in the kernel package's docs beside the other how-tos, with the content the sign-in spec lists. It says plainly that no real provider has been tried yet.
- ADR 0013 is amended so that the code lives in the `@duyquangnvx/agentcli-auth` package rather than `src/auth/`, and so that `login` continues through `ctx.again`. It moves to `accepted` when slice 05 lands.
- The sign-in tickets point here: 01 gets its answer, and 02 to 05 are built by this spec. [Sign-in issue 06](../sign-in/issues/06-check-a-real-provider.md) stays `ready-for-human`, blocked by slice 04, and gates 1.0 as the completion map says.

### Author API

Where the build departs from or settles what the inputs left open, slice by slice: (filled in as slices land.)

**Slice 01 (kernel):**

- `next` from `ctx.again` keeps `--fields` and `--json` as the call gave them, as a job's status call does; `--fields` also projects its data, as any result's.
- `Again<O>` and `AgainContext<O>` are exported as types, as `Resume` and `ResumeContext` are. `ctx.again` takes `z.input<O>`, as `apply`'s return does.
- A resource's `run` renders against the tree of the call whose command uses the resource; a command that tree does not hold fails the call as `INTERNAL`, as a command's `ctx.fail` does.
- Only an `Again` made by the call's own `ctx.again` continues it, checked through a set kept for that call. An `Again` saved from another call, or an object with `Again`'s prototype, is plain data checked against `output`, never an `INTERNAL` failure, so a destructive command can never emit a `next` without `--confirm`. The types already limit `Again` to a non-job write's `apply`, except where `output`'s input type accepts any object, such as `z.object({ data: z.unknown() })`, which a class instance fits structurally; the run-time check covers that.
- When `apply` returned `ctx.again` but the call cannot be rendered as a Command Line, such as a NUL character given through `--input`, the call still prints its data with exit 0, writes no `next`, and logs that it must be repeated with the same input through `--input`. The change already happened, so failing would invite a second one, and a log line, not `details`, fits a success, which has no Error Line.
- `ctx.clock.now()` is epoch milliseconds, but a Job Command's wait measures its deadline on a monotonic clock when `cli.run` was given no clock and under `main`. A clock passed to `cli.run` is used for both, so tests still control time.
- A `run` naming a command outside the CLI fails with `A fail's run names a command that is not in this CLI.`, since a Resource's `fail` raises it too.
- `apply`'s return is not a context that keeps literals: an enum field returned from `apply` needs `as const`, with or without `ctx.again`. This predates slice 01 and is left as is.

**Slice 02 (package, store, lock, `status`, `auth` without refresh):**

- A Resource's `create` had no `cli`, so `auth` could not reach `configDir(ctx.cli, ctx.env)`. The kernel's ResourceContext gains `cli`, the same `CliInfo` a command's Context has; `cli` was already a reserved `uses` key.
- A package can neither declare `UNAVAILABLE`, a framework code, nor raise it, since `frameworkError` is internal. A lock still held after `LOCK_WAIT_MS`, or a wait cancelled, fails `TOKEN_STORE_BUSY` (retryable) instead, declared in `auth`'s errors beside the four the sign-in spec names. The 5xx and lost-connection cases of slice 04 still fail `UNAVAILABLE`, since `ctx.fetch` raises them.
- **Lock records.** The lock file and the takeover guard, `lock.takeover`, each hold `{ pid, takenAt, id }`, `id` a random UUID per acquisition. Each is published whole: written to a temporary file of its own, then `link`ed to its name, which fails with `EEXIST` when one is there, so neither is ever seen empty. A leftover that holds no record, such as an empty file from a process killed mid-create, is judged by its modification time against the real `Date.now()`, the clock that wrote that time, never `ctx.clock`.
- **Takeover and release are serialised by the guard.** A waiter that judges the lock stale takes the guard, then removes the lock only if it is still the file it judged (same inode, bytes and modification time). A holder releases under the guard too, removing the lock only while it holds its own `id`, so a takeover cannot slip between its check and its unlink. Release waits for the guard up to `LOCK_WAIT_MS` and ignores the call's cancel, since it must run after one; failing that it leaves the lock to go stale.
- **A stale guard** is one whose pid is gone or that is older than `GUARD_STALE_MS` (10 000), far above the few file operations it is held for. It is renamed aside to a unique name, then checked to be the file judged stale; if it is not, a fresh guard was moved by mistake and is `link`ed back unless another has taken its place. Known limit: between that rename and that link, a third call can create a guard, so two calls may each believe they hold one. That needs a guard older than 10 s or with a dead pid, a call paused right between two file operations and a third arriving in that gap; POSIX gives no atomic compare-and-remove of a file, so the window is kept that small rather than closed.
- **Known limit, accepted by the sign-in spec:** a holder whose pid is alive but that has held the lock longer than `LOCK_STALE_MS`, such as one paused by a debugger, is taken over, and the two then overlap. `LOCK_STALE_MS` is twice `ctx.fetch`'s deadline, so a working holder never comes close.
- **Cancel and deadline.** Each try checks `ctx.signal` and the deadline first, and again just after taking the lock and before running the work; a lock taken too late is released through the guarded path and the call fails `TOKEN_STORE_BUSY`. Each poll sleeps on `ctx.clock.sleep(LOCK_POLL_MS, ctx.signal)`, so a cancel ends the wait at once.
- **The store folder.** `auth/` must be a real directory: a symlink or anything else in its place fails reads, writes and the lock with `TOKEN_STORE_UNREADABLE` and its fixed message, which names the folder as well as its files, and nothing is read or chmodded through it. Only a real directory is chmodded to 0700.
- **Temporary files** take a fresh random name on `EEXIST`, are `fchmod`ed to 0600 before anything is written, so a umask cannot narrow `tokens.json`, and are removed when the write or the rename fails; a call only ever removes a temporary file it created.
- **`expiresAt`** must lie within the range of a JavaScript Date, so a stored time always converts; one outside it makes the set damaged, failing `auth` and `status` with `TOKEN_STORE_UNREADABLE`.
- **Lock tests** order these interleavings with an internal `pause(step)` hook on the lock's context (`guard-judged`, `guarded`, `release-checked`, `acquired`) and a clock the test moves by hand, rather than racing many waiters; each test fails when its fix is removed.
- Nothing public writes `tokens.json` or takes the lock until `login` (03) and refresh (04), so the store's write and lock lines are tested at the store module (`packages/auth/src/store.ts`: `readTokenSet`, `writeTokenSet`, `withLock`) with the lock files written by the test. Slices 03 and 04 cover the same behaviours through `cli.run` once a command writes; the read, damage, `status` and `auth` lines already go through `cli.run`.
- `status`'s `expiresAt` is ISO 8601; the store keeps epoch milliseconds.
- A `tokenEnv` set to the empty string counts as unset: the kernel falls through to the env file, and with both empty `auth` uses the store.
- `login` and `logout` are write commands whose `plan` returns `{}` and whose `apply` throws, failing `INTERNAL`, until 03 and 05. `rejected()` against the stored set throws likewise until 04, rather than guess at an answer without refresh.

**Slice 03 (`login`):**

- **5xx.** Provider requests go through `ctx.fetch`, which raises its failure before `login` sees the answer: a 429 or 503 fails `UNAVAILABLE` (retryable), any other 5xx to a POST fails `UNANSWERED` (exit 1), and the flow is kept either way. No package code stands in, since `login` cannot see which 5xx it was. The slice 02 note that 5xx fails `UNAVAILABLE` holds only for 429 and 503; slice 04's refresh meets the same rule, where `UNANSWERED` is the honest answer for a rotating refresh token.
- **Pacing.** Each call sleeps `interval` before its first poll as well as between polls, so polls stay `interval` apart across calls without storing when the last one was sent. Each sleep is `ctx.clock.sleep(ms, ctx.signal)`, so a cancel ends it at once and no further poll is sent.
- **Cancel.** A cancel during the sleep or a poll returns `pending` with the same codes, exit 0; a poll's failure after a cancel counts as cancelled. A cancel that arrives with any answer but an approval leaves that answer to the next call and returns `pending`, so a `slow_down`, a denial or an expiry never takes the lock with an aborted signal (which would fail `TOKEN_STORE_BUSY`).
- **`slow_down`** adds 5 under the lock to the interval `device.json` holds for that flow, not to the caller's copy, so two pollers that both get it store both increases.
- **Each poll is bounded by the wait.** It is sent with `timeoutMs` of the time left before the wait or the flow ends, at most `ctx.fetch`'s 30 s, and a poll cut short by that end is treated as the wait ending: `pending`, or a new flow when the flow expired. The deadline runs on real time inside `ctx.fetch` while the end is judged on `ctx.clock`; the two agree under the system clock.
- **A planned `start`** goes straight to the re-read under the lock, so a call whose `plan` saw no usable flow returns, at once and without polling, a flow another call stored after that `plan`.
- **The wait ends at the flow's expiry** by the rule for a flow past `expiresAt`: `pending` for a different flow already in `device.json`, else a new flow, so that call returns new codes.
- **The device code request runs under the lock**, after reading both files again; that is how two first calls share one flow. A set already stored wins over every final answer, a denial included. `access_denied` clears `device.json` only while it still holds the denied flow.
- **Storing an approved set ignores the call's cancel** (still bounded by `LOCK_WAIT_MS`): the device code is spent, and dropping the set would cost the Operator a second approval.
- **Provider answers.** A 200 is parsed as the grant's answer, unless it holds an error (slice 06); any other status must be JSON `{ error }`, else `AUTH_PROVIDER_INVALID` without details. A device answer needs `expires_in` (RFC 8628 §3.2) and a token answer `token_type` (RFC 6749 §5.1), which must be `Bearer` in any case (RFC 6750), since the token is sent as one; any other type, such as `DPoP`, fails `AUTH_PROVIDER_INVALID` before anything is stored. `details.error` is set only for a registered error code (RFC 6749 §4.1.2.1 and §5.2, RFC 8628 §3.5), never other text, which may hold the device code. An `expires_in` whose time falls outside the range of a Date fails `AUTH_PROVIDER_INVALID` before anything is written, so the store never holds a time it rejects.
- **Endpoints.** `oauth()` throws to the Author when `tokenEndpoint`, `deviceAuthorizationEndpoint` or `revocationEndpoint` is not an `https://` URL, loopback included: `ctx.fetch` refuses no scheme, so nothing else keeps the device code and tokens off plain HTTP. A fake provider the eval starts as its own process needs https or a fetch passed to `cli.run`. `expiresAt` in `pending` is ISO 8601; `device.json` keeps epoch milliseconds and `interval` in seconds.
- **Errors.** `login` declares `TOKEN_STORE_UNREADABLE`, `TOKEN_STORE_BUSY`, `AUTH_PROVIDER_INVALID` and `LOGIN_DENIED`; it does not declare `tokenEnv`, which it ignores.
- **Known limit:** when two calls poll one flow, the loser's `invalid_grant` can be acted on before the winner takes the lock to store its set. The loser then starts a new flow and returns `pending`; the winner stores its set and clears that flow, so the loser's `next` returns `signed-in`. The concurrency test orders the answers so the later one arrives after the first call has ended, as the behaviour line describes.
- The `signed-in` literal returned from `apply` is written `as const`; the kernel is unchanged.
- Store lines now also run through `login` and `cli.run`: 0700 over an existing 0755 folder, 0600 files, a dead pid's lock, `TOKEN_STORE_BUSY` after `LOCK_WAIT_MS` and on cancel, and concurrent writers leaving one `tokens.json` and no temporary file. Two takers of one stale lock stay tested at the store module, which orders them with `pause`.
- The fake provider is `packages/auth/test/provider.ts` (`fakeProvider(clock, options)`), for 04 and 05 to extend with refresh, the API and revocation. It answers a request that is not a form POST, or lacks a required field, as `invalid_request`. Concurrent calls in tests each get a fake clock of their own, since one call's instant polling would otherwise run out another's lock wait; they are ordered with promises, not timers.

**Slice 04 (refresh and `rejected()`):**

- **`token()` inside `plan`.** A Resource cannot tell which phase it runs in, and `create`'s `fetch` turns read-only while `plan` runs, so the kernel refuses a refresh POST there with `UNSAFE_METHOD_IN_PLAN` before it is sent. `token()` takes that refusal, and only that, as the answer: it sends the token it has, after reading the set again under the lock (so a set another call refreshed is picked up). `create` runs right before `plan` and leaves at least `REFRESH_MARGIN_S` on the token, so this only happens in a `plan` that runs past the margin. No kernel change.
- **A dry run refreshes.** Verified in the kernel (`scope.ts`): resources are created before `scope.planning` sets the read-only fetch, so `create`'s refresh POST goes out on a dry run, while the command's own POST in `plan` still fails `UNSAFE_METHOD_IN_PLAN`.
- **Known limit:** `rejected()` inside `plan`, when its answer needs a refresh, fails `UNSAFE_METHOD_IN_PLAN`: the refresh cannot be sent there, and failing `TOKEN_REJECTED` without one would loop, since the re-run's `create` sees a token far from expiry. Its other answers (another call replaced the token, signed out, second rejection) need no POST and work in `plan`.
- **5xx and lost connections** follow slice 03: `ctx.fetch` fails a refresh with `UNAVAILABLE` for a connection never opened, a 429 or a 503, and with `UNANSWERED` (exit 1) for any other 5xx or a connection lost mid-answer. The set is kept in every case. The behaviour line "A lost connection or a 5xx on refresh fails `UNAVAILABLE`" is tested in that form. A refresh whose answer is lost after the provider rotated the token keeps the set, and the re-run's `invalid_grant` clears it and fails `AUTH_REQUIRED`, as the sign-in spec accepts.
- **Refresh request:** `grant_type=refresh_token`, `refresh_token` and `client_id`, with no `scope`, so the provider grants the original scopes (RFC 6749 §6). The answer goes through the same parsing as `login`'s token answer (`tokenSetOf` in `token-endpoint.ts`): `Bearer` only, `expires_in` within the range of a Date, `details.error` only for a registered code. `invalid_grant` is the one error with a rule; any other fails `AUTH_PROVIDER_INVALID` and keeps the set.
- **Within the margin without a refresh token:** a set that has no refresh token and has not yet expired is sent as it is; only an expired one ends the sign-in (cleared by `create`, see below for `token()`).
- **Two `AUTH_REQUIRED` messages:** `Not signed in.` when no set is stored, and `The stored sign-in can no longer be used.` when refresh or a second rejection cleared it. Both hints run `login`.
- **`rejected(token)`** takes the access token the rejected request carried, as `token()` returned it; `rejected()` without it is gone. Each stored set has an `id` (a random UUID given when the provider's answer is parsed), and `token()` remembers which set each token it returned came from. Under the lock, a stored set whose `id` differs from that set gives `TOKEN_REJECTED` without a refresh: another call refreshed it, or an earlier `rejected(token)` in the same call did. Comparing access-token strings was wrong twice over: two requests of one call rejected with one token made the second rejection clear the set the first had just stored, and a provider may keep the bearer while rotating the refresh token. A token `token()` never returned in this call fails `INTERNAL`, a bug in the command: answering `TOKEN_REJECTED` would have the Caller re-run it forever.
- **Short-lived tokens.** The refresh margin is `REFRESH_MARGIN_S` or half the token's lifetime, whichever is less, the lifetime being `expiresAt` minus `issuedAt`, which each stored set keeps (a set without `issuedAt` uses the full margin). Without that, a token living under 60 s was refreshed on every `token()`, and `create`'s refresh reset `afterRejection`, so an API rejecting every token answered `TOKEN_REJECTED` forever. After reading the set again under the lock, a set another call just wrote is used as it is when it is outside its own margin.
- **`token()` never clears the store.** When its set has expired and cannot be refreshed (no refresh token, or `invalid_grant`), it fails `AUTH_REQUIRED` with the hint running `login`, and the next call's `create` clears the set; so a dry run whose `plan` outlives a token leaves `tokens.json` in place. `create` and `rejected(token)` clear as the sign-in spec says.
- **Endpoints.** `oauth()` checks a frozen copy of `metadata`'s endpoints and uses only that copy for `login`, refresh and, in slice 05, revocation, so a later change to `metadata` cannot send a token to `http:`.
- **Access token syntax.** An access token must be RFC 6750 §2.1 `b64token` (`[A-Za-z0-9-._~+/]+=*`) in a provider answer, `login`'s or a refresh's, else `AUTH_PROVIDER_INVALID` with the fixed message, before anything is stored; a stored one outside it makes the store damaged. Otherwise a token holding CR or LF would replace a good set and then fail `INTERNAL` when the header is built. A `tokenEnv` value is the Operator's and is not checked.
- **A cancel during a refresh** fails as `ctx.fetch` fails a cancelled POST, keeps the old set and releases the lock.
- **The fixture** has `token` (the former `api`, returning the token it would send), `api` (a read that calls the fake API with `await ctx.auth.token()` and throws `await ctx.auth.rejected(token)` on 401), `twice` (two requests at once with one token) and `update` (a write whose `plan` reads the API and whose `apply` POSTs to it). The fake provider answers the refresh grant (any refresh token not spent by rotation is valid; `rotate: false` sends none back), scripts refresh answers, including a connection refused and an answer lost after rotating, answers the fake API 401 for a token the test revoked or for every token, and answers a form that repeats a parameter as `invalid_request`.

**Slice 05 (`logout`, conformance, docs):**

- **Output.** `logout` returns `{ revoked, cleared }`: whether the provider answered 200 to the revocation, and whether there was anything to clear. Signed out already, it is `{ revoked: false, cleared: false }`, exit 0. `plan`'s `revoke` is true only for a readable Token Set with `revocationEndpoint` set; `clear` is true for anything stored, a damaged file included.
- **Revocation runs under the lock**, after reading both files again, so a concurrent refresh cannot rotate the refresh token between the read and the clear. `ctx.fetch`'s 30 s deadline keeps it inside `LOCK_WAIT_MS`. It sends the endpoint copy `oauth()` checked, as a form POST with `token`, `token_type_hint` and `client_id`.
- **A failed revocation** is one `ctx.fetch` fails (`UNAVAILABLE`, `UNANSWERED`, a cancel included) or one answered with a status other than 200. It is logged with the status or `ctx.fetch`'s message, never the body, and the store is cleared anyway. Any other error is a bug and fails `INTERNAL`.
- **Damage.** A `tokens.json` or `device.json` that cannot be read or parsed is removed without revoking. Something other than a real directory where `auth/` belongs (a symlink or a file) is removed itself, without following it and without the lock, which cannot be taken there; otherwise `TOKEN_STORE_UNREADABLE`'s hint, which runs `logout`, would loop. With no `auth/` folder, `logout` takes no lock and creates nothing.
- **Errors.** `logout` declares `TOKEN_STORE_BUSY` and `TOKEN_STORE_UNREADABLE` (the folder replaced between the check and the lock). It does not declare `tokenEnv`: like `login`, it manages the store whatever the variable holds.
- **Conformance.** `packages/auth/test/bin.ts` runs the fixture CLI through `main()`, and `test/conformance.test.ts` (the `spawned` project, left out of the pre-commit hook as the other auth-free spawned suites are) runs `checkConformance` with no `skip` and no `env`. The commands using `auth` fail `AUTH_REQUIRED` in the testkit's empty config folder, and `login` and `logout` run only as dry runs, so no call reaches the network. The testkit flagged nothing. `list-limit`, `destructive-guard` and `job-wait` do not run: the fixture has no List Command, destructive command or Job Command.
- **Docs.** The how-to is `packages/agentcli/docs/how-to/sign-in-to-an-api.md`, listed in the kernel README's Guides and linked from the auth README by its GitHub URL, since both READMEs ship. The root README's layout gains `packages/auth`. The CHANGELOG describes auth's final API once under Added, with no `**Breaking:**` line for changes made within this unreleased work.
- **Store entries are regular files.** `tokens.json`, `device.json`, `lock` and `lock.takeover` are opened with `O_NOFOLLOW | O_NONBLOCK` and judged by `fstat` on that descriptor: a symlink, a directory, a FIFO or anything else not a regular file makes the store damaged (`TOKEN_STORE_UNREADABLE`), for `auth`, `status`, `login` and the lock alike. `O_NONBLOCK` means a FIFO in a file's place fails at once instead of blocking the open, so that limit needs no separate record. A symlinked config folder (`$XDG_CONFIG_HOME/<cli>` pointing elsewhere) is the Operator's choice and is followed; only `auth/` itself and the entries in it are checked.
- **`logout` and wrong-type entries.** A symlink is removed itself, never its target. A directory or other non-regular entry is renamed within `auth/` to `.<name>-damaged-<uuid>`, keeping what it holds, and the path is logged; when that rename fails, `logout` fails `TOKEN_STORE_UNREADABLE` with a hint naming the folder to fix by hand. A `lock` or `lock.takeover` that is not a regular file is never held by a call, so `logout` removes or moves it aside before taking the lock, which otherwise could not be taken.
- **Revoke only from a whole store.** `plan` and, under the lock, `apply` revoke only when `tokens.json` holds a valid set and `device.json` is valid or absent. A damaged file beside a valid set means the store cannot be trusted, so it is cleared without revoking.
- **Verification URIs** from the provider and from `device.json` must be absolute `https://` URLs, by the same `HttpsUrl` schema `oauth()` checks the endpoints with: a provider answer with any other fails `AUTH_PROVIDER_INVALID`, and a stored one makes the store damaged.
- The fake provider treats a revoked refresh token as spent, so a refresh with it after `logout` gets `invalid_grant`.
- `post` in `token-endpoint.ts` takes `ctx.fetch` rather than a `ProviderCall`, since revocation raises no `AUTH_PROVIDER_INVALID`.

**Slice 06 (an OAuth error answered with 200):**

- `read()` tells an error answer by its body, not only its status: a 200 holding a string `error` and no `access_token` is an error answer, which every rule for that error then covers, `slow_down` included. A 200 holding both is a token answer. An unregistered `error` in a 200 fails `AUTH_PROVIDER_INVALID` without `details.error`, as with 400.
- GitHub's `slow_down` carries a new `interval`. It is not read: `login` still adds 5 s to the interval `device.json` holds (RFC 8628 §3.5), which gives the same value GitHub sends (its documented +5 s).
- The aliases are one table in `token-endpoint.ts`, applied in `read()`, so every rule and `details.error` see only the registered code. `ProviderCall.invalid` takes an optional fixed hint for the two client-setup codes. `incorrect_client_credentials` is not in that table, since at device authorization it means a wrong client ID; only `refreshTokenSet` reads it as `invalid_grant`. The live check of 2026-11-22 found GitHub sends `incorrect_client_credentials`, not `bad_refresh_token`, for a rotated refresh token, and `slow_down` forever for a redeemed device code; both fakes' GitHub modes answer so.
- The fake provider's GitHub mode, `fakeProvider(clock, { github: true })`, answers its OAuth errors with 200, an `error_description`, and on `slow_down` the new `interval`.

**Slice 07 (`examples/github`):**

- `gh-agent` places `login`, `logout` and `status` under `auth`, as the how-to does, and adds `whoami`, which returns `{ login, id, name }` from `GET https://api.github.com/user`. A 401 throws `ctx.auth.rejected(token)`. Any other status or a body that is not a user fails `GITHUB_INVALID`.
- **Rate limits.** GitHub sends a spent rate limit as a 403 or a 429 with `x-ratelimit-remaining: 0`. Both fail retryable, exit 4. A 403 one fails `GITHUB_RATE_LIMITED` with `details.retryAt` from `x-ratelimit-reset` and the hint `Re-run the same command after <retryAt>.`, the shape `UNAVAILABLE` has. A 429 never reaches the command: `ctx.fetch` fails it `UNAVAILABLE` first, with `retryAt` only from `Retry-After`, because it discards the answer, `x-ratelimit-reset` included. Making both carry the same code and reset time needs a kernel change (a command cannot raise `UNAVAILABLE`, and cannot see a 429's headers), so the codes differ. Any other 403 fails `GITHUB_FORBIDDEN`, exit 5.
- The client ID is `GITHUB_APP_CLIENT_ID` in `examples/github/github.ts`, the Maintainer's GitHub App (Device Flow and token expiration on); a device-flow client ID is public by design. No `scope`: a GitHub App's permissions come from its registration.
- **The bin** `gh-agent.ts` starts with `#!/usr/bin/env -S node --conditions=source` and is executable, so it runs the workspace's source; `test/conformance.test.ts` spawns that file itself. `examples/todo/todo.ts` has neither: the eval writes a launcher for it.
- **The suite has a fake GitHub of its own**, `examples/github/test/fake-github.ts`, instead of the auth tests' fake in GitHub mode: biome forbids an example from importing anything under `packages/`, since an example uses agentcli as an Author would, and an Author cannot import the package's tests. It follows GitHub's docs (2026-11-21): errors with 200, `slow_down` with the new `interval`, `token_type` `bearer`, a `ghu_` access token living 8 hours and a `ghr_` refresh token living 6 months, both rotated on each refresh, which drops the old pair, and `GET /user` answering 401 `Bad credentials` to a token it does not know. A refresh token rotated away gets `incorrect_client_credentials` and a redeemed device code `slow_down`, as the real GitHub answered on 2026-11-22. Every call in the suite checks its output for the fake's token prefixes and device code.
- `examples/github/test/conformance.test.ts` is in the `spawned` project, left out of the pre-commit hook; `checkConformance` runs with no `skip` and no `env`, and runs the same checks as the auth fixture's.
- `pnpm example:github` runs it on source, as `pnpm example` runs `todo`. `test:pack` reads only `packages/`, so the private example needs no exclusion.

### Slices

One ticket each under [issues/](issues/), in this order, with no release between them:

| # | Slice |
|---|---|
| 01 | Kernel: `ctx.again`, `ctx.clock` (epoch `now`), `run` on a Resource's `fail`, export `DEFAULT_WAIT_S` |
| 02 | Package skeleton, `test:pack` and release for kernel + auth, the token store and lock, `status`, and `auth` reading `tokenEnv` or the stored Token Set without refresh; `rejected()` with `tokenEnv` |
| 03 | `login`: the two-call device flow against a fake RFC 8628 server |
| 04 | Refresh in `create` and `token()`, and `rejected()` against the store |
| 05 | `logout` with revocation, the fixture CLI's conformance test, the how-to, ADR 0013 accepted, the sign-in tickets closed |
| 06 | An OAuth error answered with 200, as GitHub sends one |
| 07 | `examples/github`, an example CLI that signs in to GitHub |

## Testing Decisions

- **What a good test is:** a test runs a CLI the way a Caller does and asserts on what comes out: exit code, data, stderr, the files in the scratch config folder and their modes, and the requests the fake server received. It never reaches into the package's internals, and no test recomputes the expected value with the code under test.
- **Seams:** the same three the setup and testkit packages use, and no new one.
  - **`cli.run(argv, options)`, in-process.** This is the main seam, for every behaviour of `login`, `logout`, `status`, `auth`, refresh and `rejected()`.
    - `options.fetch` is a fake server implementing RFC 8628, RFC 6749 and RFC 7009, plus the fake API. It covers each optional field both ways: `interval`, `expires_in`, `refresh_token` in a refresh answer, and `verification_uri_complete`.
    - `options.env` points `XDG_CONFIG_HOME` at a scratch folder, and sets `tokenEnv` when a test needs it.
    - `options.clock` is a fake clock, so the 5 s interval, `slow_down`, `DEFAULT_WAIT_S`, `LOCK_WAIT_MS`, `LOCK_STALE_MS` and expiry run instantly.
    - Concurrency is tested with several `cli.run` calls at once.
    - A dead holder is tested with a lock file the test writes, holding a pid that does not exist.
  - **A spawned fixture CLI under `checkConformance`**, in the `spawned` vitest project, with nothing skipped.
  - **`test:pack`**, which installs the kernel and auth tarballs, type-checks a CLI using `oauth`, and runs its `status`.
- **Kernel changes** are tested at the kernel's existing seams. A command defined in the test calls `ctx.again` and `ctx.clock` through `cli.run`. A Resource defined in the test fails with `run`. Type-level tests show that `again` is absent from `run`, from a read's Context, from a destructive command's Context and from a job's `apply`.
- **Acceptance:** [behaviours.md](behaviours.md) lists every checkbox from sign-in issues 02 to 05, rewritten where this spec changes them, plus this spec's own behaviours. A slice is done when every line in its groups has a test.
- **Prior art:**
  - The setup package's tests, which fake a Resource through `cli.run` and use scratch `HOME` and config folders.
  - The kernel's job tests, which use a fake `Clock`.
  - The testkit's example conformance test.
- **Platform:** only POSIX file modes are asserted. The suite has run only on macOS.
- **How slices are built:** test-first (`/tdd`), one behaviour at a time.

## Out of Scope

- A real provider: [sign-in issue 06](../sign-in/issues/06-check-a-real-provider.md), `ready-for-human`.
- Auth in the example `todo` CLI, and the eval task.
- Windows guarantees: the store writes the same files, but nothing is tested there.
- Everything the sign-in spec lists as out of scope: the browser flow, discovery, the keychain, resource indicators, client credentials and token exchange.
- Publishing.

## Further Notes

- [logto-io/cli-auth](https://github.com/logto-io/cli-auth) was read again on 2026-11-20, at `0.1.0-beta.0`. ADR 0013's rejection stands:
  - Its lock spins forever, with no takeover and no timeout.
  - Its device flow blocks the agent.
  - Its store uses a fixed temporary name, does not chmod a folder that already exists, and requires `expires_in`.
  - It refreshes without the lock when no access token is cached.

  Each of these is a regression line in [behaviours.md](behaviours.md).
- `login`'s wait is the job wait, 600 s, because Claude Code moves a long call to the background rather than killing it (completion map, decisions). On a harness that kills long calls, the Caller cancels, and `login` returns `pending`.
