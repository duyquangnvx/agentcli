# 02: stdout is the data, and the Envelope goes

Status: resolved

**What to build:** In JSON mode a successful call prints its data alone on stdout, `null` when there is none. A truncated result ends stderr with `{"next":{input,command}}`, a dry run with `{"dryRun":true}`. `RunResult` gains `data`, `next` and `dryRun` and loses `envelope`; the `Envelope` and `SuccessExtras` types go from the code and the package's exports. See `../spec.md`.

**Blocked by:** 01

- [x] A command returning an object, an array, a scalar and `undefined` prints that value, or `null`, as one JSON line on stdout
- [x] `--fields` projects what stdout prints
- [x] A truncated result ends stderr with the `next` line, after any `ctx.log` line; running its `command` fetches the rest, as the existing truncation tests show
- [x] A dry run prints the changes on stdout and ends stderr with `{"dryRun":true}`
- [x] `cli.run(...)` returns `data`, `next` and `dryRun`; no test reads `envelope`
- [x] `scripts/test-pack.ts` expects `{"greeting":"Hello, Ada"}`, and `pnpm check` passes
- [x] No mention of the Envelope remains in `src/`, `example/`, `test/` or README; `OUTPUT_CONTRACT`, the `--json` description and README describe the new contract
- [x] ADR 0006 is `accepted`
- [x] A `**Breaking:**` line under `## Unreleased` in CHANGELOG.md says callers read data straight from stdout, and `next` and `dryRun` from the last line of stderr
