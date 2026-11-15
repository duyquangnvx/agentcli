# 01: `ctx.fetch` sends once, bounded and classified

Status: resolved

**What to build:** Every command context gets `ctx.fetch(input, init?)`, the global `fetch` signature plus `timeoutMs`, that sends each request once under a deadline, reads the body before returning, and turns what the server did not answer into `UNAVAILABLE` (retryable) or `UNANSWERED` (failure) by method, as the table in `../spec.md` lays out. `RunOptions.fetch` replaces the global `fetch` it sends through.

**Blocked by:** None

- [x] A request past its deadline (`DEFAULT_TIMEOUT_MS`, or `timeoutMs`) fails, whether it stalls before the headers or while the body is read
- [x] No connection, 429 and 503 fail as `UNAVAILABLE`, exit 4, for every method
- [x] A timeout, dropped connection or other 5xx fails as `UNAVAILABLE` for GET, HEAD, OPTIONS, PUT, DELETE and as `UNANSWERED`, exit 1, `retryable: false`, for POST and PATCH; the hint says the request may have taken effect and to check before re-running
- [x] `Retry-After`, in seconds or as an HTTP date, sets `details.retryAt` and the hint names it
- [x] 2xx, 3xx and 4xx return as a `Response` whose body can still be read
- [x] The fake `fetch` sees each request exactly once
- [x] No message or detail contains the query string or a header value; a test sends `?access_token=secret` and asserts `secret` appears nowhere in stdout or stderr
- [x] The underlying error is the `cause`
- [x] `engines.node` is `>=22`
- [x] ADR 0004 records "the re-run is the retry" and the method-based split; GLOSSARY defines **Unanswered Request**; README's table gains a row
