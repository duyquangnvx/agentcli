# 03: `ctx.fetch` in `plan` sends only safe methods

Status: ready-for-agent

**What to build:** In `plan`, `ctx.fetch` refuses a method that is not safe under RFC 9110 (anything but GET, HEAD, OPTIONS, TRACE) before sending it, in a dry run and a normal run alike, so a dry run cannot write. Recorded in docs/adr/0001-dry-run-via-plan-apply.md.

**Blocked by:** None

- [x] A POST, PUT, PATCH or DELETE from `plan` fails `INTERNAL` without reaching the server
- [x] GET from `plan` and any method from `apply` or `run` are sent as before
