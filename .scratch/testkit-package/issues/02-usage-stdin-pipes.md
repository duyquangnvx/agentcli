# 02: Usage, stdin and closed pipes

Status: ready-for-agent

Blocked by: 01

**What to build:** Add three checks:

- `usage-exit`: an unknown command and an unknown flag exit 2.
- `stdin-closed`: each example runs with stdin an open pipe the parent never writes, and must end within the deadline. A hang fails this check, not `deadline`.
- `pipe-closed`: each `read` example runs with the parent's read end of stdout closed right after spawn, and again with stderr closed. Each time it must print no stack and exit with the code it has with both pipes open.

See the testkit spec (Running, Checks).

- [ ] Behaviours: Usage and stdin
- [ ] An `## Unreleased` line in CHANGELOG
