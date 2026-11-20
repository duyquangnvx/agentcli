# 03: `login`: the two-call device flow

Status: resolved

**What to build:** `login` as in the sign-in spec's `login` section, continuing through `ctx.again`:

- `plan` returns `{ step }`;
- the first call requests a device code and writes `device.json` under the lock;
- the second call polls on `ctx.clock` until `DEFAULT_WAIT_S`, the flow's expiry or cancel, following `interval` and `slow_down`;
- every final answer is acted on under the lock, after reading both files again.

Use `AUTH_PROVIDER_INVALID` for unusable answers, non-JSON included, and `LOGIN_DENIED`. Build the fake RFC 8628 server for the tests.

See `../spec.md` (`login`, Provider answers).

**Blocked by:** 02

- [x] Behaviours: `login`
- [x] `pnpm check` passes
- [x] An `## Unreleased` line in CHANGELOG
