# 05: Probe what a Bash call shows of stderr and exit codes

Status: ready-for-agent

**What to build:** The probe in `../spec.md`: one headless run in which the agent runs `sh -c 'echo out; echo err >&2; exit 3'` bare and piped into `head`, with the harness recording from the stream's Bash tool results whether `err` and the exit code reach the agent.

**Blocked by:** 01. The first answer comes from one run by hand before the testkit sprint; this ticket makes it repeatable.

- [ ] `pnpm eval --probe` writes the four facts (stderr seen, exit code seen; bare and piped) to the report
- [ ] The facts are added to the completion map's Notes
