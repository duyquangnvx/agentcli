# 01: A read job waits until done or `--wait`

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `job: { done }` on a `read` command; the framework re-calls `run` with backoff until `done` or the wait ends. `--wait` added through the Job Command's input, `0` to `MAX_WAIT_S`, default `DEFAULT_WAIT_S`. `next` as `{ command, cursor? }`, `still running:` on a TTY, and `OUTPUT_CONTRACT` describing a running job. `--schema` marks the job, and the testkit appends `--wait 0` to every Job Command it runs. Fixture CLI in `test/` with a fake server. See `../spec.md`.

**Blocked by:** the testkit sprint (`../../testkit/spec.md`)

- [ ] A status that turns final on the third check returns it with exit 0 and no `next`
- [ ] `--wait 0` on a running job makes one check and returns the running status at once, with `next` the same call without `--wait`
- [ ] With fake timers, checks start at 0, 1, 3, 7, 15, 25, 35 s, and none starts after the wait ends
- [ ] `--wait 601`, `--wait -1` and `--wait 1.5` fail as usage errors; `--help` lists `--wait` with its default
- [ ] `job` on a List Command is a `createCli` issue; `wait` is still a valid input key on a command without `job`
- [ ] `--schema` shows `job: { resume: "<its own path>" }` on the job and on no other command
- [ ] The testkit runs a fixture read job's example with `--wait 0` and finishes within its deadline
- [ ] A List Command's `next` still carries `cursor`; existing `next` tests pass
- [ ] An `### Added` line, and a `### Changed` line starting with `**Breaking:**` for `RunResult.next.cursor` becoming optional, in CHANGELOG
