# 01: A failure writes an Error Line on stderr

Status: resolved

**What to build:** In JSON mode a failed call prints nothing on stdout and writes `{"error":{code,message,hint,details,retryable}}` as the last line of stderr, after any `ctx.log` line and after an unexpected error's stack. `RunResult` gains `error`, taken from the output the call built. Success output is untouched until 02. See `../spec.md`.

**Blocked by:** None

- [x] A usage error (e.g. an unknown flag), a `CliError` thrown by a command, and an unexpected `Error` each leave stdout empty and end stderr with the Error Line; exit codes unchanged
- [x] A command that logs and then throws: the log line comes before the Error Line
- [x] An unexpected error: its stack comes before the Error Line
- [x] `cli.run(...).error` holds the error body; the tests assert on it instead of `envelope.error`
- [x] TTY output is unchanged
- [x] `OUTPUT_CONTRACT` and README describe where errors go
- [x] A `**Breaking:**` line under `## Unreleased` in CHANGELOG.md says callers read errors from the last line of stderr
