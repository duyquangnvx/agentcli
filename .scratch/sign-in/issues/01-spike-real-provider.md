# 01: Sign in to a real provider

Status: ready-for-human
Type: prototype

**Question:** Does the first real provider, ztask's or Facebook's sign-in, follow RFC 8628 closely enough for the two-call device flow in `../spec.md`, and what must `oauth(...)` take to cover it? Throwaway script against the live provider, then the answer below; a person registers the client and approves the sign-in.

Check against RFC 8628 and RFC 6749:

- [ ] The device authorization request and its response fields (`device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, `interval`)
- [ ] Polling: the token endpoint or its own (Facebook documents `device/login_status`), and the `authorization_pending`, `slow_down`, `access_denied` and `expired_token` answers
- [ ] Response content type, and whether it needs `Accept: application/json`
- [ ] Refresh tokens: issued, rotated on use, lifetime; `invalid_grant` when revoked
- [ ] Revocation endpoint (RFC 7009)
- [ ] Whether a response names the signed-in account, so `signed-in` could carry it
- [ ] The scopes a first command needs
- [ ] How the waiting `login` hands back `next`: modelled as a Job Command ([long-jobs](../../long-jobs/spec.md)) or through `ctx.again(pending)`, and whether a job may set its own poll interval from the server's `interval` and `slow_down`

**Done when:** the answer is appended under `## Answer`, `../spec.md` and the fake server's shape are updated to match, and the spec moves to `ready-for-agent`.
