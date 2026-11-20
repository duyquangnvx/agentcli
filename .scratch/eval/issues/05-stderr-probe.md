# 05: Probe what a Bash call shows of stderr and exit codes

Status: resolved

Built by [the eval package spec](../../eval-package/spec.md), which records where the build departs from this ticket.

**What to build:** The probe in `../spec.md`: one headless run in which the agent runs `sh -c 'echo out; echo err >&2; exit 3'` bare and piped into `head`, with the harness recording from the stream's Bash tool results whether `err` and the exit code reach the agent.

**Blocked by:** 01. The first answer comes from one run by hand before the testkit sprint; this ticket makes it repeatable.

- [x] `pnpm eval probe --runs 1` writes the four facts (stderr seen, exit code seen; bare and piped) to a probe report in `packages/eval/results/`, read from the stream's Bash tool results
- [x] The facts are in the completion map's Notes (the hand run of 2026-11-17); [eval-package issue 06](../../eval-package/issues/06-baseline-run.md) refreshes them with `pnpm eval probe`
