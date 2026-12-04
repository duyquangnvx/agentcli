---
status: accepted
---

# An issuer grant discovers its endpoints and is its own Server, and agentcli speaks OAuth itself

Amends [ADR 0023](0023-one-token-store-per-server.md), which deferred discovery and keyed the store by the token endpoint's origin. Providers such as Keycloak, Okta and Google publish their endpoints, and a CLI that writes them by hand breaks when the provider moves one. So `deviceGrant()` and `loopbackGrant()`, renamed from `rfc8628()` and `rfc8252()` with the RFC numbers moved to their docs, take `metadata: { issuer }` beside written endpoints, which stay for providers that publish none, as GitHub does.

`login` discovers when it starts a flow: `/.well-known/oauth-authorization-server` inserted before the issuer's path (RFC 8414), and on a 404 `/.well-known/openid-configuration` appended to it (OpenID Connect Discovery). The `issuer` the metadata names must equal the one declared exactly, as both specifications require, or `login` fails `AUTH_PROVIDER_INVALID`. The token and revocation endpoints are recorded with the sign-in, as written ones are.

The Server of an issuer grant is its issuer, path included. Its token endpoint may sit on another origin (Google: `accounts.google.com` issues, `oauth2.googleapis.com` takes tokens), so ADR 0023's rule that a recorded token endpoint off the folder's origin is a damaged store cannot hold for it. Instead a refresh and a revocation discover again, one request more each, and go on only when the recorded endpoints equal the discovered ones: a discovery that fails is `UNAVAILABLE`, and endpoints that differ are `TOKEN_STORE_UNREADABLE`, so a token never goes where its issuer no longer points. Other commands, `status` included, do not discover. Two issuers on one origin, such as Keycloak's `https://kc.example/realms/a` and `/realms/b`, are two Servers, each with its own folder, named from the origin and the path's percent-encoded characters, its own sign-ins, and its own Target: `--server` restates the issuer, and a Server Variable takes the whole issuer URL. Written endpoints keep the origin rule, so a CLI that moves from written endpoints to an issuer, or to an issuer on another origin, loses its stored sign-ins and signs in again. Store keys and Targets depend on this, so it is hard to reverse.

A Loopback Grant that knows its issuer, discovered or written, has its listener check the redirect's `iss` (RFC 9207): one naming another issuer is refused as a wrong `state` is, and a missing one when the metadata sets `authorization_response_iss_parameter_supported`. So `LoopbackGrant.authorizationUrl(request)` became `authorization(call, request)`, async since it may discover, answering the URL and the issuer to expect; `exchange` keeps taking a bare `code`. A listener that cannot build the URL reports its error over the IPC channel, so `login` fails with it rather than `LOGIN_LISTENER_FAILED`. A Grant reports untrusted data of its own in the store through `ProviderCall.unreadable()`.

agentcli keeps its own OAuth wire, without `oauth4webapi` ([duyquangnvx/issues#465](https://github.com/duyquangnvx/issues/issues/465)). That library covers the standard parts, but would replace about 160 of 480 lines while needing a `customFetch` adapter for GitHub's errors answered with 200, the CLI's User-Agent and `signal`; its deprecated `allowInsecureRequests` to allow `http://` on loopback hosts; it loses `.error` on a 401 with `WWW-Authenticate`; and it adds a second runtime dependency. Revisit when DPoP, JWT client authentication or `id_token` validation is needed.

## Considered Options

- The issuer's origin as the Server, the issuer only in the store key: rejected. A Target could not tell two realms on one origin apart, so `--server https://kc.example` would restate a write to either.
- The issuer's origin as the Server, with every command discovering: rejected. `status` and every call would make a request, and fail when the provider is down, to learn what the CLI already declares.
- Keeping ADR 0023's origin rule for issuer grants: rejected. It refuses Google's split origins, and it says nothing about an endpoint the issuer moved on its own origin.
- Discovering once and caching the metadata: rejected for now. A cache needs its own expiry and invalidation, and one request per refresh costs little beside the refresh.
- `oauth4webapi` for the wire: deferred, as above.
