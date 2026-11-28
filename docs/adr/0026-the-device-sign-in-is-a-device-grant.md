---
status: accepted, amended by ADR 0029
---

Amended by [ADR 0029](0029-a-grant-is-a-device-grant-or-a-loopback-grant.md): a Grant is a Device Grant or a Loopback Grant.

# The device sign-in is a Device Grant the CLI passes in

Amends [ADR 0023](0023-one-token-store-per-server.md). `oauth()` spoke only RFC 8628 with RFC 6749 refresh, so a provider whose device flow has another wire format, such as Facebook Login for Devices, could not sign in without a change to the package. What varies between such providers is narrow: how a flow starts, how it is polled, and whether and how tokens are refreshed and revoked. The store, the lock, when to refresh, what a 401 does, the `login`, `logout` and `status` commands and the token variable do not vary. So `oauth()` takes `grant`, a function of the values of `env` that returns a Device Grant for the call, and the package ships one, `rfc8628(...)`; a provider-specific Device Grant lives with the CLI that needs it, since agentcli follows standards.

The kernel keeps what its own behaviour depends on in the Token Set (an id it makes, access token, expiry, refresh token, and whether it came from a refresh after a rejection) and in a pending flow (an id it makes, so a call can tell its own flow from one another call stored, user code, verification URI, expiry, interval). Everything else, such as a device code or the endpoints a set was signed in with, is the Device Grant's data, which the store keeps opaque and validates with the schemas the Device Grant gives. A Device Grant answers in relative seconds; the kernel turns them into times with its clock, keeps the old refresh token when a refresh brings none, adds 5 seconds to the interval on a slow-down, and checks every answer against the invariants no Device Grant may break: a verification URI that is a server URL, an access token an `Authorization: Bearer` header can carry, a positive lifetime.

The store folder is named from `grant.server`, a server URL the Device Grant declares, in place of the token endpoint's origin; `rfc8628` declares that origin, so folders are unchanged. Since the kernel no longer reads endpoints, it records the server in each file it writes and reads a file recorded for another server as damaged; `rfc8628` still checks that its recorded token endpoint is on that origin. Files written before this change are read as damaged and not migrated: `logout`, then sign in again.

## Considered Options

- A seam at the sign-in method, covering a loopback browser flow or a pasted API key as well: rejected until a second such method exists, as its `login` differs in what it shows and how it waits, and one method gives no second case to shape the interface.
- Shipping a Facebook Device Grant in the package: rejected, as above.
- Leaving the check that a token goes back only to its own server to each Device Grant: rejected, a Device Grant written outside the package could skip it; the kernel's recorded server holds for all of them.
