# 06: An OAuth error answered with 200

Status: resolved

Built by d92735c.

**Why:** GitHub's token endpoint answers device-flow polls with HTTP 200 and an `error` field ("Until the user enters the code, GitHub will respond with a 200 status and an `error` response", GitHub docs, 2026-11-21), where RFC 6749 §5.2 says 400. `read()` in `packages/auth/src/token-endpoint.ts` takes every 200 as a token answer, so the first poll of a GitHub `login` fails `AUTH_PROVIDER_INVALID`.

**What to build:** a 200 whose JSON body has a string `error` and no `access_token` is read as that error answer, at every endpoint `read()` serves (device authorization, polling, refresh), so `authorization_pending`, `slow_down` (with GitHub's new `interval`), `expired_token`, `access_denied` and `invalid_grant` behave as they do with 400. The fake server gains a GitHub mode that answers its errors with 200. A 200 with neither `error` nor a valid token answer still fails `AUTH_PROVIDER_INVALID`. The auth spec's Provider answers and the how-to say a provider may send its errors with 200. A CHANGELOG `### Fixed` line.

**Blocked by:** —

- [x] `login` against the fake server's GitHub mode: pending, then `slow_down`, then signed in
- [x] `access_denied`, `expired_token` and a refresh's `invalid_grant` answered with 200 behave as with 400
- [x] A 200 with an unregistered `error` and no token fails `AUTH_PROVIDER_INVALID` with no `details.error`
- [x] `pnpm check` passes
