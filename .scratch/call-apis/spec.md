# Call APIs

## Why

A CLI that wraps an HTTP API, such as one that publishes posts and uploads photos through the Facebook Graph API, needs three things the framework lacks today:

- **A request that hangs.** Node's `fetch` waits minutes for an answer, longer than the caller's own timeout (an agent harness kills a command after about two minutes). The kill tells the agent nothing: not which request hung, not whether a post went out.
- **A write sent twice.** When a POST times out, the server may already have applied it. An agent that re-runs the command publishes the post twice. Only the code that sent the request knows it may have arrived.
- **A token the agent's session lacks.** Long-lived tokens belong in a file the operator writes once, not in every shell that runs the CLI.

## Decisions

### `ctx.fetch`

- Every context (`run`, `plan`, `apply`) gets `ctx.fetch(input, init?)`, the global `fetch` signature with a `string` or `URL` input, plus `timeoutMs`. `RunOptions.fetch` replaces the global `fetch` it sends through, so tests answer as a fake server.
- **Sent once.** It never resends; the re-run is the retry, and the error tells the caller whether a re-run is safe.
- **Bounded.** Each request has a deadline, `DEFAULT_TIMEOUT_MS` (30 s) unless `timeoutMs` says otherwise, well under a harness's timeout so the command reports its own failure before it is killed. The deadline covers the whole exchange: `ctx.fetch` reads the body before it returns, so a stall while reading is classified like any other. API answers are small; streaming large downloads is out of scope.
- **Classified.** What the server did not answer becomes a `CliError`; every answer it did give returns as a `Response`, for the command to map to its own codes.

| What happened | Method | Code | Exit class |
| --- | --- | --- | --- |
| No connection was made (DNS, refused) | any | `UNAVAILABLE` | retryable |
| 429, or 503 | any | `UNAVAILABLE` | retryable |
| Timeout, connection dropped, or another 5xx | GET, HEAD, OPTIONS, TRACE, PUT, DELETE | `UNAVAILABLE` | retryable |
| Timeout, connection dropped, or another 5xx | any other, such as POST or PATCH | `UNANSWERED` | failure |
| Any other answer (2xx, 3xx, 4xx) | any | returned as a `Response` | — |

- Idempotency follows the method, as RFC 9110 defines it. No per-request override until a command needs one.
- A `Retry-After` header sets `details.retryAt` (ISO time) and the hint names the time.
- `UNANSWERED`'s hint says the request may have taken effect and to check before re-running. A command that knows how to check catches the error and rethrows its own with that command line in the hint.
- Messages and details name the method, origin and path, never the query string or headers, since APIs such as Graph take the access token as a query parameter.
- The original error stays as `cause`.

### Files as request bodies

- `ctx.openFile(path)` returns a `File` named after the path's base name, read from disk lazily, usable as a `fetch` body or a `FormData` part.
- Opening fails before any request is sent: a missing path or a directory is a Usage Error (`FILE_NOT_FOUND`, `NOT_A_FILE`) naming the path; denied access is `FILE_ACCESS_DENIED`, exit class permission. A `write` command opens its files in `plan`, so a dry run checks them too.
- A request with a body gets more time to send it: its deadline is `timeoutMs` plus the body's size over `MIN_UPLOAD_BYTES_PER_SECOND` (256 KiB/s). A size-based budget keeps the `Blob` body, so `fetch` still sends a `Content-Length`, which wrapping the body in a stream to watch its progress would lose.

### The env file

- `main()` reads `$XDG_CONFIG_HOME/<cli>/.env`, else `~/.config/<cli>/.env`, with `util.parseEnv`. A variable set in the process environment wins over the file, and an empty value still counts as unset. A missing file is not an error; an unreadable one fails as `ENV_FILE_UNREADABLE`, exit class permission.
- `run()` reads a file only when `RunOptions.envFile` names one, so tests never touch the real home directory.
- Only the variables a command declares are read, as today. Values never appear in output.
- The `MISSING_ENV` hint, command help and root help name the file's path as the other place to set a variable.

### Node

`engines.node` moves to `>=22`: Node 20 reached end of life in April 2026.

### Rejected

- **Ctrl-C handling and `ctx.signal`.** Agents do not press Ctrl-C; a harness that gives up kills the process, and output printed after a SIGTERM is usually discarded. The per-request deadline is what lets the command fail clearly instead. Revisit with the first long, multi-step command, as an `AbortSignal` the command bounds itself with.
- **Retries with backoff inside `ctx.fetch`.** A wait inside the run spends the caller's time where it cannot see it, and resending a write that may have arrived applies it twice.
- **An idle timeout that resets as body bytes go out.** It needs the body as a stream, which drops `Content-Length`, and nothing yet shows the size-based budget falls short.
- **Fallbacks from a config file to flags.** Flags are the call itself; a hidden default from a file makes the same command line behave differently per machine.
