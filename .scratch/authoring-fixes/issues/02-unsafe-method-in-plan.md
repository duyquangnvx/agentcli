# 02: A non-safe request from `plan` fails as `UNSAFE_METHOD_IN_PLAN`

Status: ready-for-agent

**What to build:** `ctx.fetch` in `plan` refusing a non-safe method throws the framework code `UNSAFE_METHOD_IN_PLAN` (Exit Class `failure`) from `FRAMEWORK_ERRORS` instead of a plain `Error`. See `../spec.md` and ADR 0001.

**Blocked by:** None

- [ ] A POST from `plan` fails with `UNSAFE_METHOD_IN_PLAN`, exit 1, before the fake `fetch` sees it, in a dry run and a normal run; message names method and path, never the query
- [ ] Root `--schema` lists `UNSAFE_METHOD_IN_PLAN`
- [ ] `docs/how-to/call-an-api.md` names the code where it says `INTERNAL` today
- [ ] A line under `## Unreleased` in CHANGELOG.md
