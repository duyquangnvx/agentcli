---
status: proposed
---

# stdout holds only data; errors go to stderr

A call prints its data, and nothing else, as one JSON value on stdout (`null` when there is none). A failure prints nothing on stdout and writes an Error Line, `{"error":{code,message,hint,details,retryable}}`, as the last line of stderr; the exit code still carries the Exit Class. The `{"ok":…}` Envelope put errors on stdout, and CFA ADR 0029 measured how that fails silently when composed: `cli | jq -r .url` prints `null`, `ID=$(cli …)` hands the error text on as an id, `cli > out.json` hides the error in the file. It also put `.data.` in every `jq` path.

In JSON mode the framework writes at most one line of its own to stderr, a JSON object with one key (`error`, `next` or `dryRun`), after every log line, so a script reads the last line. On a TTY these stay text.

## Considered Options

- Keep the Envelope: rejected, one stream to parse does not pay for the silent failures above.
- Error as a bare `{code,…}` line: rejected, the `error` key tells it apart from `next` and from log text on the same stream.
- Empty stdout when a command returns nothing: rejected, `JSON.parse("")` throws, and stdout should always parse.
