---
status: accepted, amended by ADR 0045 and ADR 0048
---

Amended by [ADR 0045](0045-oauth-env-holds-only-the-server-variables.md): `env` holds only the Server Variables; a variable signing in reads that does not pick the Server goes in `grantEnv`, which the hint does not name and which declares no `--server`.

Amended by [ADR 0048](0048-a-token-variable-per-server.md): a CLI may name a Token Variable per Server, so a prod token is not sent to staging; `--server` stays required on a write all the same.

# A write names its Server with `--server`, which checks and never picks

Amends [ADR 0023](0023-one-token-store-per-server.md) and [ADR 0027](0027-one-token-set-per-account.md). The variables of `oauth({ env })` pick the Server, and they come from a session-wide `export`, the Env File or a schema default. So an agent that exported `ACME_SERVER=staging` early in a session, then was asked to work on prod, sends every `write` to staging, and with `.default("prod")` a call that names nothing writes to prod. A Target is named on every call and never comes from a default or the Env File, and a Server is the costliest Target to get wrong.

So when `oauth()`'s `env` declares a variable, `auth` declares `--server` as Resource `input` ([ADR 0030](0030-a-resource-declares-input.md)), reading the command's `effect`: required on a `write` or `destructive` command, optional on a `read` and on `status`, absent on `login` and `logout`, which change only the store on the machine. The variables still pick the Server; `--server` only restates it, so a sign-in and the calls after it cannot go to different Servers, which is why ADR 0023 rejected a `--server` that picks. It matches the picked Server's origin, as the URL parser normalizes it, or its name, from `oauth({ serverName: (env) => string })`, in any case as an Account label matches ([ADR 0032](0032-an-account-label-matches-regardless-of-case.md)). The name is worked out from `env` on each call and never keys the store, so it cannot drift from the endpoints as ADR 0023 feared. A CLI without `serverName` is matched by origin only; an empty name fails the call as `INTERNAL`. `login` and `status` print `serverName` beside `server`.

A missing `--server` fails `SERVER_REQUIRED`, and one that names another Server fails `SERVER_MISMATCH`, both Usage Errors whose message names the Server the environment picks, by name and origin, since seeing `staging` when prod was meant is how the caller notices. The hint names the variables that pick the Server, not a command line to re-run. `--server` stays required with `tokenEnv` set: unlike an Account, a token does not decide the Server, and a prod token can be sent to staging. A `destructive` command's `--confirm` still names only its own Target, as ADR 0010 and ADR 0027 defer joining Targets.

## Considered Options

- `--server` that picks the Server: rejected, as in ADR 0023.
- Requiring the variables to be set in the process environment, not by a default or the Env File: rejected. One `export` still covers the whole session, so no call names its Server.
- `--server` taking the origin only: rejected. An origin such as `https://oauth2.googleapis.com` does not read as prod.
- `--server` taking the values of `env`: rejected. It breaks when `env` holds several variables or a free URL.
- Joining the Server into `--confirm`: deferred until a CLI needs it.
- The same rule for a CLI that picks its API by a variable without `oauth()`, as with an API key and `ACME_API_URL`: deferred until a CLI needs it; such a CLI declares its own Target field.
