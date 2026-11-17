# stdout holds only data

## Why

The Envelope puts errors on stdout, so a composed call fails silently: `cli | jq -r .url` prints `null`, `ID=$(cli …)` hands the error text on as an id, `cli > out.json` hides the error in the file. See [ADR 0006](../../docs/adr/0006-stdout-only-data.md); it moves to `accepted` when ticket 02 lands. Item 1 of [the architecture spec](../completion/architecture.md).

## Decisions

### JSON mode (piped, or `--json`)

| Call | stdout | Last line of stderr | Exit |
| --- | --- | --- | --- |
| Success | the data as one JSON value, `null` when there is none | none | 0 |
| Truncated success | the data | `{"next":{"input":…,"command":"…"}}` | 0 |
| Dry run | the changes | `{"dryRun":true}` | 0 |
| Failure | nothing | `{"error":{code,message,hint,details,retryable}}` | the Exit Class |

- The framework writes at most one line of its own per call, and it is always the last line of stderr: after every `ctx.log` line and after an unexpected error's stack.
- `next` keeps `input` here. Its shape becomes `{cursor, command}` with List Commands, item 2, not in this feature.
- `--fields` projects the data as today.

### TTY mode

Unchanged: data or `render` output on stdout; `more: …`, `dry run: …` and `error [CODE]: …` as text on stderr.

### `RunResult`

`{ exitCode, stdout, stderr, data?, error?, next?, dryRun? }`, taken from the output the call built, not re-parsed. `data` is set on any JSON-mode success, `null` included; `error` on any JSON-mode failure. `envelope` goes, and so do the exported `Envelope` type and `SuccessExtras`. `ErrorBody` stays exported as the shape of `error`.

### Contract text

`OUTPUT_CONTRACT` in `output.ts`, which root help prints, the `--json` flag's description in `GLOBAL_FLAGS`, and README's "One parseable channel" row and "Errors go to stdout" design choice all describe the new contract.

## Out of scope

- List Commands, `ctx.page`, the `{cursor, command}` shape of `next`: item 2.
- Any change to exit codes or TTY output.
