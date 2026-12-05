---
"@duyquangnvx/agentcli": minor
---

**Breaking:** a hand-written `LoopbackGrant` implements `authorization(call, request)`, which answers `{ url, responseIssuer? }` as a promise, in place of `authorizationUrl(request)`, which answered the URL. A `ProviderCall` built by hand, as in a test, adds `unreadable()`, which makes `TOKEN_STORE_UNREADABLE`; `identify`'s `ctx` does not carry it. To upgrade, replace `authorizationUrl(request)` with `async authorization(call, request)` returning `{ url }`, and add `unreadable` to a `ProviderCall` built by hand.
