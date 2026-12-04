---
status: accepted
---

# An API Client sends a FormData or Blob body as it is

Amends [ADR 0039](0039-an-api-client-subpath-on-fetch.md). An API Client's `request` and `find` take a body that is JSON, a `FormData` or a `Blob` (a `File` included), so a CLI wrapping an API that takes uploads keeps the client's credentials, `refine`, status table, redirect and origin rules instead of calling `ctx.fetch` itself. `fetch` can read both again, so a redirect resends them as it resends JSON. `plan` returns the body itself, such as a `File` from `ctx.openFile`, and a Dry Run prints a `FormData` as its parts, each file in it as a `File` prints, without reading their contents.

A body's `content-type` comes from the body and wins over the client's `headers`: `application/json` for JSON, the one `fetch` sets with the boundary for a `FormData`, and `Blob.type` for a `Blob`, or `application/octet-stream` when it is empty (RFC 9110 §8.3).

## Considered Options

- A per-request `headers` on `ApiRequest` to set the type of a raw body: rejected, since `Blob.type` already carries it.
- `ReadableStream`, `ArrayBuffer` and string bodies: rejected. A stream cannot be resent on a redirect, and bytes or a string fit in `new Blob([...], { type })`.
- `plan` returns a file path and `apply` opens it: rejected. Every CLI that uploads would repeat it, and the file can change between the two.
