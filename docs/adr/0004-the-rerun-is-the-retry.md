# The re-run is the retry: `ctx.fetch` sends once

`ctx.fetch` never resends a request. What the server did not answer fails the call, and the error tells the caller whether running the command again is safe: `UNAVAILABLE` (retryable) when the request cannot have been applied or its method is idempotent under RFC 9110, `UNANSWERED` (failure) when a POST or PATCH may have been applied. A wait inside the run spends the agent's time where it cannot see it, and resending a write that may have arrived applies it twice, such as a post published twice. Waiting on a job the caller started is another matter: the wait has a known end, and it ends with `next` the caller sees (ADR 0012). Each request runs under a deadline well below an agent harness's own timeout, so the command reports its failure before it is killed, and `ctx.fetch` reads the body under that deadline, so a stall while reading is classified the same way. A deadline shorter than the connect can fire before the connection opens, and a POST then reports `UNANSWERED` although nothing was sent; that errs on the safe side, since the hint only asks the caller to check before re-running.

## Considered Options

- Retries with backoff inside `ctx.fetch`: rejected, for the two reasons above.
- A per-request `idempotent` override: deferred until a command sends a POST that is safe to repeat.
- Returning every answer, 5xx included, as a `Response`: rejected, each command would have to reimplement the method-based split, and the one that forgets turns an unanswered write into a usage-looking failure.
