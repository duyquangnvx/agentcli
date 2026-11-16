# 03: How-to: call an API

Status: ready-for-agent

**What to build:** `docs/how-to/call-an-api.md`. See `../spec.md` and ADR 0004 and 0005.

**Blocked by:** 01

- [ ] Covers `ctx.fetch` with `timeoutMs`, mapping a 4xx `Response` to the command's own Error Codes, `UNAVAILABLE` vs `UNANSWERED` and what the caller does with each, a List Command whose cursor holds the API's page token, `ctx.openFile` as a body, and a token read from `env` and the env file
- [ ] Its ` ```ts ` blocks pass `test:pack`
- [ ] README's "Guides" list links it
