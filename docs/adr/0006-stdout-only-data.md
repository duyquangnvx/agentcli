---
status: accepted
---

# stdout holds only data; errors go to stderr

A call prints its data, and nothing else, as one JSON value on stdout (`null` when there is none). A failure prints nothing on stdout and writes an Error Line, `{"error":{code,message,hint,details,retryable}}`, as the last line of stderr; the exit code still carries the Exit Class. The `{"ok":…}` Envelope put errors on stdout, and CFA ADR 0029 measured how that fails silently when composed: `cli | jq -r .url` prints `null`, `ID=$(cli …)` hands the error text on as an id, `cli > out.json` hides the error in the file. It also put `.data.` in every `jq` path.

In JSON mode the framework writes at most one line of its own to stderr, the Framework Line, a JSON object with one key (`error`, `next` or `dryRun`), after every log line, `dispose`'s and [`onRunEnd`](0025-on-run-end-observes-every-run.md)'s included, so a script reads the last line. The one other line it may write is a fixed notice right before an Error Line whose `details` could not be serialised, naming its code; the details are left out. On a TTY these stay text. A call cancelled past its grace exits 130 or 143 with no Framework Line ([ADR 0011](0011-resources-declared-per-command.md)).

The Framework Line is written before the data: the framework writes stdout only once stderr has drained, so under `2>&1` the line lands before the data even when a large log fills the pipe. The wait is bounded at 500 ms: a parent that reads only stdout and never stderr gets the data anyway, in whatever order, rather than a call that never ends. It is kept there: `| head -c N` and Claude Code's 2,000-character preview of a saved large result both keep the head, and a failure has no data, so its Error Line is last either way. The cost is that `| tail` drops a `next`.

## Considered Options

- Keep the Envelope: rejected, one stream to parse does not pay for the silent failures above.
- Error as a bare `{code,…}` line: rejected, the `error` key tells it apart from `next` and from log text on the same stream.
- Empty stdout when a command returns nothing: rejected, `JSON.parse("")` throws, and stdout should always parse.
- Writing the framework's line after the data under `2>&1`: rejected, `| head -c N` and a head-only preview would cut it off.
- A token-compressed format such as TOON: rejected, JSON is the only format and agents read it with `jq`.
