# 01: Sign in to a real provider

Status: ready-for-human
Type: prototype

**Question:** Does ztask's sign-in follow RFC 8628 closely enough for the two-call device flow in `../spec.md`, and what must `oauth(...)` take to cover it? Throwaway script against the live provider, then the answer below; a person registers the client and approves the sign-in. Facebook Login for Devices is not RFC 8628 (its own `device/login_status`, `app_id|client_token`, `error_subcode` answers, no refresh token), so it is out of scope until a CLI needs an adapter.

Check against RFC 8628 and RFC 6749:

- [ ] The device authorization request and its response fields (`device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, `interval`)
- [ ] Polling at the token endpoint, and the `authorization_pending`, `slow_down`, `access_denied` and `expired_token` answers
- [ ] What a second poll of an already-approved device code answers (`invalid_grant`, `expired_token`, or the set again), which the concurrent-poll rule in `../spec.md` relies on
- [ ] Response content type, and whether it needs `Accept: application/json`
- [ ] Refresh tokens: issued or not, rotated on use, lifetime; `invalid_grant` when revoked
- [ ] Revocation endpoint (RFC 7009)
- [ ] Whether a response names the signed-in account, so `signed-in` could carry it
- [ ] The scopes a first command needs
- [ ] How the waiting `login` hands back `next`: a write Job Command ([long-jobs](../../long-jobs/spec.md), with `--wait`) or `ctx.again(pending)`, and whether a job may set its own poll interval from the server's `interval` and `slow_down`

**Done when:** the answer is appended under `## Answer`; `../spec.md` and the fake server's shape are updated to match; issue 03's **Blocked by** names the ticket that builds the chosen mechanism (`../../long-jobs/issues/03-write-job-resumes.md` for a Job Command, or a new ticket for `ctx.again`); and the spec moves to `ready-for-agent`.
