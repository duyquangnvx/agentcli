---
status: accepted
---

# An API Client subpath, on fetch, with no pagination and no Passthrough Command factory

`@duyquangnvx/agentcli/http` exports an **API Client**, `httpApi(options)` with `HTTP_ERRORS`, `bearer` and `pathOn`, which a CLI wraps in its own Resource. Three CLIs on agentcli each wrapped a REST+JSON API with an HTTP layer of their own, `gh-agent` in `examples/github`, portal-console-cli and ztask-cli, and they mapped the same statuses to differently named Error Codes with different Exit Classes. `gh-agent` was built first as the testbed, to be extracted once a second CLI needed it; two do now, so the client is extracted with all three moving onto it, and has three real adapters rather than a guessed seam.

The client sends one request and does not page. The three APIs page three ways, an RFC 8288 `Link` header, `page` and `totalPages` in the body, and `offset` and `total` in the body, so each CLI's List Commands page on top of it, and the `Link` parser stays in `examples/github`.

A Passthrough Command, which sends a request the caller writes and returns the body, stays a pattern of a few lines on the client, shown by `gh-agent`'s `api get|post|patch|put|delete`, one command per method so its Effect is static. ztask's `api get` is driven by its OpenAPI index and refuses writes, and portal has none, so a factory would fit one CLI of three.

The client is built on `ctx.fetch` with no dependency. ky, ofetch and openapi-fetch cover URL, query and JSON handling, which is the small part; what is deep here, Error Codes with Exit Classes, a 401 through `/auth`, the lock on the API's origin and base path, and `ctx.fetch`'s retry classes (ADR 0004), none of them has. tRPC and oRPC need the server built on them, and none of the three APIs is. A 401 goes to `credentials.rejected` before `refine`, so `/auth` hears of every refused token; `refine` sees a 401 only when there is no `rejected`. The client sends with `redirect: "manual"` and follows a redirect itself only for an idempotent request to a `Location` on the API's origin and base path, at most 5 in a row, since the Fetch standard strips only `Authorization` on a cross-origin redirect and an API key in another header would follow it.

## Considered Options

- Keep an HTTP layer per CLI: rejected for the drift in codes and Exit Classes above, which an agent driving two of the CLIs meets as two meanings of one status.
- Pagination strategies in the client, chosen per API: rejected while each API pages differently and only one CLI uses each strategy.
- A Resource exported ready-made: rejected, since each CLI owns its `uses`, extra codes and where `baseUrl` comes from.
- OpenAPI-typed paths in the client: left to sit on top, as ztask's `ApiPath` is a subset of `/${string}`.
