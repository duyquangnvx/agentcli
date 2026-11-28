---
status: accepted
---

# One Token Set per Account, named by `--account`

Amends [ADR 0023](0023-one-token-store-per-server.md). A server kept one Token Set, so a CLI that acts as several Accounts of one server could not keep them side by side: `yt` signs in once per YouTube Channel, each grant acting as one Channel, all on Google's servers. So `oauth()` takes `identify(token, ctx) => { key, label }`, which the CLI gives when it signs in as several Accounts. `login` runs it on the access token right after the exchange, with `ctx` holding `ctx.fetch`, the Device Grant's `invalid` and `unavailable` errors, and the values of `env`. If it fails, `login` fails with its error and stores nothing; the flow is cleared, so the next `login` starts a new one. Without `identify`, a server keeps one Token Set as before. The provider says who signed in, so the key is never one the caller chose, and `login` takes no `--account`: logging in again to a known Account replaces its Token Set and label.

Each Account's Token Set lives in `<configDir>/auth/<server>/<account>/`, which also holds its lock, so refresh, its lock and a rejected refresh are per Account. The account folder is named by ADR 0023's folder rule with `.` encoded too: every UTF-8 byte of a character outside `a-z0-9-` is percent-encoded, and a name over 100 characters keeps its readable start and ends in `~` and a hash of the key. Encoding `.` means no key gives `.`, `..`, or the name of a file the server folder holds (`device.json`, the lock, now `lock.json`, and the temporary files), since each of those has a dot. The pending flow belongs to no Account yet, so it stays in the server folder under its own lock. `identify` runs while that lock is held, so another call polling the flow does not take its spent code for expired and start a new flow. Only `login` takes that lock, so commands wait for no one. A `login` that stores a Token Set marks the flow with the Account instead of clearing it, so another call polling the same flow ends signed in as that Account too. The Token Set records its Account, and one whose key does not name its folder is read as damaged. `status` lists every Account with its key, label and expiry.

With `identify`, `auth` declares `--account` as Resource `input` ([ADR 0030](0030-a-resource-declares-input.md)), reading the command's `effect`. A `write` or `destructive` command must name its Account, even with one stored, since the Account is its Target; `logout` must name it too. A read may leave it out when exactly one Account is stored. Left out with several, the call fails `ACCOUNT_REQUIRED`, a Usage Error whose message lists the stored Accounts. A `--account` that names no stored Account fails `AUTH_REQUIRED`, naming those that are. With no Account stored, any call fails `AUTH_REQUIRED` with the hint to sign in, before `--account` is judged. With `tokenEnv` set, the token decides the identity, so `--account` fails `ACCOUNT_WITH_TOKEN`, a Usage Error. That is the one exception to the Target rule. `logout --account` clears only that Account's folder. With Accounts, a damaged file in the server folder is removed by hand, as the hint says.

A `destructive` command's `--confirm` still names only the command's own Target ([ADR 0010](0010-confirm-names-the-target.md)), not the Account. Joining the Account into `--confirm` is deferred until a CLI has a destructive command on an Account, as ADR 0010 defers joining several Target fields until a CLI needs them.

A Token Set stored before a CLI added `identify`, at `<server>/tokens.json`, is not read or migrated: the Operator signs in again.

## Considered Options

- `login --account <key>`, checked against what the provider says: rejected. The provider decides who signed in, and a mismatch would cost the Operator a second approval.
- A key the CLI makes up, such as an index: rejected. It would drift from the identity it stands for.
- An index file listing the Accounts: rejected. Listing the folders is the one source of truth, and an index could disagree with them.
- `--account` required on a read with one Account stored: rejected. Reading does not change the Account, and one Account leaves nothing to choose.
- Making `--account` required in the input schema of `write` commands: rejected. The input check would fail before the store is read, so the error could not name the stored Accounts.
- `--confirm` naming the Account as well as the Target: deferred, as above.
- Keeping the lock file named `lock`: rejected. An Account with key `lock` would get that folder name.
