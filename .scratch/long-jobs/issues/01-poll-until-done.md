# 01: A job command polls until done or `--wait`

Status: ready-for-agent

**What to build:** `job: {}` on `defineCommand` (resume is the command itself), `--wait` with `DEFAULT_WAIT_S`, `ctx.poll` with backoff and `ctx.signal`, and `next` as `{ command, cursor? }` pointing back at the command when the wait runs out. Fixture CLI in `test/` with a fake server. See `../spec.md`.

**Blocked by:** None

- [ ] A status that turns final on the third check returns it with exit 0 and no `next`
- [ ] `--wait 0` on a running job returns the running status at once with `next` the same call without `--wait`
- [ ] Checks are spaced from `POLL_START_MS` up to `POLL_MAX_MS` (fake timers)
- [ ] `ctx.poll` is a type error on a command without `job`
- [ ] A List Command's `next` still carries `cursor`; existing `next` tests pass
- [ ] An `### Added` line in CHANGELOG, and a `**Breaking:**` line if `RunResult.next` changes shape
