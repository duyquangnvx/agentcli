# 04: Decide the JSON mode once, before resolving

Status: resolved

**What to build:** The choice between the JSON Envelope and human output is made once, before the Command Tree is resolved, by scanning argv through the Command Line module. Today an error raised before flag parsing (e.g. an unknown command) only honours a literal `--json`, so `todo --json=true lsit` on a TTY prints human error text.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `todo --json=true lsit` with a TTY prints an error Envelope and exits with the usage Exit Class
- [ ] `--json`, `--json=true` and a non-TTY stdout each select JSON; `--json=false` on a TTY does not
- [ ] The mode is computed in one place
