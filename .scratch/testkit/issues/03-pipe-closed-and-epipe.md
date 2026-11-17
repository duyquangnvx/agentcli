# 03: `pipe-closed` check and a quiet exit on EPIPE

Status: ready-for-agent

**What to build:** The `pipe-closed` check, which pipes each `read` example into a reader that closes after 1 byte, and the framework fix it exposes: a closed stdout ends the process silently with exit 0. See `../spec.md`.

**Blocked by:** 01

- [ ] Before the fix, `pipe-closed` fails on the example CLI with a large list, naming the EPIPE stack
- [ ] After it, `todo list | head -c 1` prints no stack and the CLI exits 0
- [ ] A `### Fixed` line in CHANGELOG
